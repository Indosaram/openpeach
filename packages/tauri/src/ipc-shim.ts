export interface TauriIpcShimOptions {
  openpeachPort: number;
  ipcToken: string;
  proxyOrigin?: string;
  windowLabel?: string;
  appName?: string;
  tauriVersion?: 'v2' | 'v1';
  commands?: string[];
  withGlobalTauri?: boolean;
}

function safeJsonForInlineScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Generates the self-contained browser JavaScript IIFE implementing `@tauri-apps/api` v2
 * `window.__TAURI_INTERNALS__` (`invoke`, `transformCallback`, `runCallback`, `convertFileSrc`,
 * `metadata`, `plugin:event|listen`, `plugin:event|emit`, `plugin:event|unlisten`) and
 * `window.__TAURI_EVENT_PLUGIN_INTERNALS__` (`unregisterListener`), plus v1 `__TAURI_IPC__`
 * fallback and OpenPeach WebSocket / postMessage event bridging.
 */
export function buildTauriIpcShimScript(options: TauriIpcShimOptions): string {
  const config = {
    openpeachPort: options.openpeachPort,
    ipcToken: options.ipcToken,
    proxyOrigin: options.proxyOrigin ?? '',
    windowLabel: options.windowLabel ?? 'main',
    appName: options.appName ?? 'Tauri App',
    tauriVersion: options.tauriVersion ?? 'v2',
    commands: options.commands ?? [],
    withGlobalTauri: options.withGlobalTauri !== false,
  };

  const serializedConfig = safeJsonForInlineScript(config);

  return `(function () {
  if (typeof window === 'undefined') return;
  if (window.__OPENPEACH_TAURI_SHIM_LOADED__) return;
  window.__OPENPEACH_TAURI_SHIM_LOADED__ = true;

  var CFG = ${serializedConfig};
  var OPENPEACH_BASE = 'http://127.0.0.1:' + CFG.openpeachPort;
  var INVOKE_URL = OPENPEACH_BASE + '/api/tauri/invoke';
  var ASSET_URL = OPENPEACH_BASE + '/api/tauri/asset';
  var WS_URL = 'ws://127.0.0.1:' + CFG.openpeachPort + '/ws';
  var WINDOW_LABEL = CFG.windowLabel || 'main';
  var SHIM_INSTANCE_ID = 'op_' + Math.random().toString(36).slice(2) + '_' + Date.now();

  var nextCallbackId = 1;
  var nextEventId = 1;
  var callbacks = new Map();
  var eventListeners = new Map();
  var eventById = new Map();
  var recentEmittedKeys = new Map();

  function recordEmittedKey(key) {
    var now = Date.now();
    recentEmittedKeys.set(key, now);
    if (recentEmittedKeys.size > 64) {
      recentEmittedKeys.forEach(function (ts, k) {
        if (now - ts > 5000) recentEmittedKeys.delete(k);
      });
    }
  }

  function wasRecentlyEmitted(key) {
    var ts = recentEmittedKeys.get(key);
    if (!ts) return false;
    if (Date.now() - ts > 3000) {
      recentEmittedKeys.delete(key);
      return false;
    }
    return true;
  }

  function transformCallback(callback, once) {
    var id = nextCallbackId++;
    if (typeof callback === 'function') {
      callbacks.set(id, { fn: callback, once: Boolean(once) });
    }
    return id;
  }

  function runCallback(id, data) {
    var entry = callbacks.get(id);
    if (!entry) return;
    if (entry.once) {
      callbacks.delete(id);
    }
    try {
      entry.fn(data);
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.error === 'function') {
        console.error('[OpenPeach Tauri Shim] Callback error:', err);
      }
    }
  }

  function unregisterCallback(id) {
    callbacks.delete(id);
  }

  function registerEventListener(eventName, handlerId, target) {
    var eventId = nextEventId++;
    var entry = {
      id: eventId,
      event: String(eventName),
      handlerId: handlerId,
      target: target || null,
    };
    var bucket = eventListeners.get(entry.event);
    if (!bucket) {
      bucket = new Map();
      eventListeners.set(entry.event, bucket);
    }
    bucket.set(eventId, entry);
    eventById.set(eventId, entry);
    return eventId;
  }

  function unregisterListener(eventName, eventId) {
    var entry = eventById.get(eventId);
    if (entry) {
      eventById.delete(eventId);
      var bucket = eventListeners.get(entry.event);
      if (bucket) {
        bucket.delete(eventId);
        if (bucket.size === 0) {
          eventListeners.delete(entry.event);
        }
      }
      if (typeof entry.handlerId === 'number') {
        callbacks.delete(entry.handlerId);
      }
      return;
    }
    if (eventName) {
      var namedBucket = eventListeners.get(String(eventName));
      if (namedBucket) {
        var namedEntry = namedBucket.get(eventId);
        namedBucket.delete(eventId);
        if (namedBucket.size === 0) {
          eventListeners.delete(String(eventName));
        }
        if (namedEntry && typeof namedEntry.handlerId === 'number') {
          callbacks.delete(namedEntry.handlerId);
        }
      }
    }
  }

  function dispatchLocalEvent(eventName, payload, windowLabel) {
    var bucket = eventListeners.get(String(eventName));
    if (!bucket || bucket.size === 0) return;
    var snapshot = Array.from(bucket.values());
    for (var i = 0; i < snapshot.length; i++) {
      var entry = snapshot[i];
      runCallback(entry.handlerId, {
        event: entry.event,
        id: entry.id,
        payload: payload,
        windowLabel: windowLabel || WINDOW_LABEL,
      });
    }
  }

  function resolveParentTargetOrigin() {
    try {
      if (typeof document !== 'undefined' && document.referrer) {
        var refOrigin = new URL(document.referrer).origin;
        if (
          refOrigin === OPENPEACH_BASE ||
          refOrigin === 'http://localhost:' + CFG.openpeachPort
        ) {
          return refOrigin;
        }
      }
    } catch (_e) {
      // Fall back to OPENPEACH_BASE
    }
    return OPENPEACH_BASE;
  }

  function postToParent(msg) {
    try {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        window.parent.postMessage(msg, resolveParentTargetOrigin());
      }
    } catch (_e) {
      // Ignore cross-origin postMessage restrictions
    }
  }

  function sendAuthenticatedInvoke(cmd, args, options) {
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('OpenPeach Tauri shim requires fetch()'));
    }
    return fetch(INVOKE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-OpenPeach-Tauri-Token': CFG.ipcToken,
      },
      body: JSON.stringify({
        cmd: cmd,
        args: args && typeof args === 'object' ? args : {},
        options: options || undefined,
      }),
    }).then(function (res) {
      return res
        .json()
        .catch(function () {
          return { ok: false, phase: 'ipc', error: 'Invalid JSON response (HTTP ' + res.status + ')' };
        })
        .then(function (data) {
          if (!res.ok || (data && data.ok === false)) {
            var message = (data && data.error) || 'Tauri invoke failed (HTTP ' + res.status + ')';
            var err = new Error(message);
            err.status = res.status;
            if (data && data.phase) err.phase = data.phase;
            throw err;
          }
          return data ? data.result : undefined;
        });
    });
  }

  function invoke(cmd, args, options) {
    var safeArgs = args && typeof args === 'object' ? args : {};

    if (cmd === 'plugin:event|listen') {
      var listenEvent = String(safeArgs.event || '');
      var handlerId = Number(safeArgs.handler);
      var eventId = registerEventListener(listenEvent, handlerId, safeArgs.target);
      return Promise.resolve(eventId);
    }

    if (cmd === 'plugin:event|unlisten') {
      unregisterListener(safeArgs.event, Number(safeArgs.eventId));
      return Promise.resolve(null);
    }

    if (cmd === 'plugin:event|emit' || cmd === 'plugin:event|emit_to') {
      var emitEvent = String(safeArgs.event || '');
      var emitPayload = safeArgs.payload;
      var targetLabel =
        (safeArgs.target && typeof safeArgs.target === 'object' && safeArgs.target.label) ||
        safeArgs.label ||
        WINDOW_LABEL;

      dispatchLocalEvent(emitEvent, emitPayload, targetLabel);

      var dedupKey = emitEvent + ':' + JSON.stringify(emitPayload === undefined ? null : emitPayload);
      recordEmittedKey(dedupKey);

      postToParent({
        type: 'tauri_ipc_event',
        event: emitEvent,
        payload: emitPayload,
        windowLabel: targetLabel,
        sourceShimId: SHIM_INSTANCE_ID,
        timestampMs: Date.now(),
      });

      if (typeof fetch === 'function') {
        sendAuthenticatedInvoke(cmd, {
          event: emitEvent,
          payload: emitPayload,
          windowLabel: targetLabel,
        }).catch(function () {
          // Local listeners already ran; ignore network errors when offline/unit-tested
        });
      }
      return Promise.resolve(null);
    }

    var startedAt = Date.now();
    return sendAuthenticatedInvoke(cmd, safeArgs, options).then(
      function (result) {
        postToParent({
          type: 'tauri_ipc_log',
          cmd: cmd,
          ok: true,
          durationMs: Date.now() - startedAt,
          timestampMs: Date.now(),
        });
        return result;
      },
      function (err) {
        postToParent({
          type: 'tauri_ipc_log',
          cmd: cmd,
          ok: false,
          error: err && err.message ? err.message : String(err),
          durationMs: Date.now() - startedAt,
          timestampMs: Date.now(),
        });
        throw err;
      }
    );
  }

  function convertFileSrc(filePath, protocol) {
    var raw = String(filePath == null ? '' : filePath);
    var proto = protocol ? '&protocol=' + encodeURIComponent(String(protocol)) : '';
    return ASSET_URL + '?path=' + encodeURIComponent(raw) + proto;
  }

  var metadata = {
    currentWindow: { label: WINDOW_LABEL },
    currentWebview: { label: WINDOW_LABEL, windowLabel: WINDOW_LABEL },
  };

  window.__TAURI_INTERNALS__ = {
    invoke: invoke,
    transformCallback: transformCallback,
    runCallback: runCallback,
    unregisterCallback: unregisterCallback,
    convertFileSrc: convertFileSrc,
    metadata: metadata,
    plugins: {
      path: { sep: '/', delimiter: ':' },
    },
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: unregisterListener,
  };

  // Tauri v1 compatibility fallback
  window.__TAURI_IPC__ = function (message) {
    if (!message || typeof message !== 'object') return;
    var cmd = message.cmd;
    var callback = message.callback;
    var error = message.error;
    var forwarded = {};
    var keys = Object.keys(message);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k !== 'cmd' && k !== 'callback' && k !== 'error') {
        forwarded[k] = message[k];
      }
    }
    invoke(cmd, forwarded).then(
      function (res) {
        if (typeof callback === 'number') runCallback(callback, res);
      },
      function (err) {
        if (typeof error === 'number') {
          runCallback(error, err && err.message ? err.message : String(err));
        }
      }
    );
  };

  if (CFG.withGlobalTauri && !window.__TAURI__) {
    window.__TAURI__ = {
      core: {
        invoke: invoke,
        convertFileSrc: convertFileSrc,
        transformCallback: transformCallback,
      },
      event: {
        listen: function (event, handler, options) {
          var handlerId = transformCallback(handler, false);
          return invoke('plugin:event|listen', {
            event: event,
            target: (options && options.target) || { kind: 'Any' },
            handler: handlerId,
          }).then(function (eventId) {
            return function unlisten() {
              unregisterListener(event, eventId);
              return invoke('plugin:event|unlisten', { event: event, eventId: eventId });
            };
          });
        },
        once: function (event, handler, options) {
          var handlerId = transformCallback(handler, true);
          return invoke('plugin:event|listen', {
            event: event,
            target: (options && options.target) || { kind: 'Any' },
            handler: handlerId,
          }).then(function (eventId) {
            return function unlisten() {
              unregisterListener(event, eventId);
              return invoke('plugin:event|unlisten', { event: event, eventId: eventId });
            };
          });
        },
        emit: function (event, payload) {
          return invoke('plugin:event|emit', { event: event, payload: payload });
        },
      },
    };
  }

  function handleIncomingBridgeMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.sourceShimId && msg.sourceShimId === SHIM_INSTANCE_ID) return;

    if (msg.type === 'tauri_ipc_event' && typeof msg.event === 'string') {
      var dedupKey = msg.event + ':' + JSON.stringify(msg.payload === undefined ? null : msg.payload);
      if (wasRecentlyEmitted(dedupKey)) return;
      dispatchLocalEvent(msg.event, msg.payload, msg.windowLabel);
      return;
    }

    if (msg.type === 'tauri_reload') {
      dispatchLocalEvent('openpeach://tauri_reload', msg, WINDOW_LABEL);
      if (typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('openpeach:tauri-reload', { detail: msg }));
        } catch (_e) {
          // Ignore
        }
      }
    }
  }

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('message', function (ev) {
      handleIncomingBridgeMessage(ev && ev.data);
    });
  }

  // Subscribe to OpenPeach WebSocket for tauri_ipc_event and tauri_reload when running in a browser
  if (typeof WebSocket === 'function' && typeof document !== 'undefined') {
    try {
      var ws = new WebSocket(WS_URL);
      ws.addEventListener('message', function (ev) {
        if (typeof ev.data !== 'string') return;
        try {
          handleIncomingBridgeMessage(JSON.parse(ev.data));
        } catch (_e) {
          // Ignore non-JSON frames
        }
      });
    } catch (_e) {
      // Ignore WS connection failures in restricted contexts
    }
  }
})();`;
}

/**
 * Wraps the Tauri browser IPC shim in a `<script>` tag ready for `<head>` injection.
 */
export function buildTauriIpcShimTag(options: TauriIpcShimOptions): string {
  return `<script data-openpeach-tauri-shim="true">\n${buildTauriIpcShimScript(options)}\n</script>`;
}
