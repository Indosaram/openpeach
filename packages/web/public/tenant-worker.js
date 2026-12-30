/**
 * OpenPeach 4-Context Architecture — Tenant Worker (`tenant-worker.js`)
 *
 * Runs application logic & layout commits off the main browser thread:
 * - Binds a direct `MessageChannel` port to `shell-worker.js`
 * - Enforces rate-limited microtask backpressure coalescing:
 *   passes messages immediately below 600 msgs / 100ms, and batches in-order
 *   per microtask at or above threshold without dropping a single message.
 */

(function initTenantWorker(globalScope) {
  'use strict';

  const DEFAULT_THRESHOLD = 600;
  const DEFAULT_WINDOW_MS = 100;
  const DEFAULT_MAX_QUEUE_SIZE = 10000;

  function createTenantRuntime(postHost, nowFn, scheduleMicrotask) {
    let shellPort = null;
    let commitSeq = 0;
    let threshold = DEFAULT_THRESHOLD;
    let windowMs = DEFAULT_WINDOW_MS;
    let maxQueueSize = DEFAULT_MAX_QUEUE_SIZE;
    let disposed = false;

    const windowTimestamps = [];
    const coalesceQueue = [];
    let microtaskScheduled = false;
    let isFlushing = false;
    let appEventHandler = null;
    let viewport = { width: 393, height: 852, scale: 3 };

    const stats = {
      totalSent: 0,
      immediateSent: 0,
      coalescedBatches: 0,
      coalescedMessages: 0,
      maxBatchSize: 0,
      droppedCount: 0,
      receivedFromShell: 0,
      commitsProcessed: 0,
    };

    function pruneWindow(now) {
      const cutoff = now - windowMs;
      let dropIdx = 0;
      while (dropIdx < windowTimestamps.length && windowTimestamps[dropIdx] <= cutoff) {
        dropIdx += 1;
      }
      if (dropIdx > 0) {
        windowTimestamps.splice(0, dropIdx);
      }
    }

    function recordWindowTimestamp(now) {
      windowTimestamps.push(now);
      const maxLen = threshold + 1;
      if (windowTimestamps.length > maxLen) {
        windowTimestamps.splice(0, windowTimestamps.length - maxLen);
      }
    }

    function enqueueMessage(message) {
      if (coalesceQueue.length >= maxQueueSize) {
        stats.droppedCount += 1;
        return false;
      }
      coalesceQueue.push(message);
      return true;
    }

    function deliverToShell(payload) {
      if (shellPort && typeof shellPort.postMessage === 'function') {
        shellPort.postMessage(payload);
      } else {
        postHost({ type: 'tenant_unrouted', payload });
      }
    }

    function flushCoalescedQueue() {
      microtaskScheduled = false;
      if (disposed || !shellPort || isFlushing || coalesceQueue.length === 0) return;
      isFlushing = true;
      let flushedAny = false;
      try {
        while (!disposed && shellPort && coalesceQueue.length > 0) {
          const batch = coalesceQueue.splice(0, coalesceQueue.length);
          const now = nowFn();
          pruneWindow(now);
          stats.coalescedBatches += 1;
          stats.coalescedMessages += batch.length;
          if (batch.length > stats.maxBatchSize) {
            stats.maxBatchSize = batch.length;
          }
          flushedAny = true;
          deliverToShell({
            type: 'tenant_batch',
            messages: batch,
            batchSize: batch.length,
            windowCount: windowTimestamps.length,
            timestamp: now,
          });
        }
      } finally {
        isFlushing = false;
      }
      if (flushedAny && !disposed) {
        postHost({ type: 'tenant_stats', requestId: null, stats: getStats() });
      }
    }

    function sendToShell(message) {
      if (disposed) return;
      const now = nowFn();
      pruneWindow(now);
      stats.totalSent += 1;

      if (!shellPort) {
        recordWindowTimestamp(now);
        enqueueMessage(message);
        return;
      }

      if (!isFlushing && coalesceQueue.length === 0 && windowTimestamps.length < threshold) {
        recordWindowTimestamp(now);
        stats.immediateSent += 1;
        isFlushing = true;
        try {
          deliverToShell(message);
        } finally {
          isFlushing = false;
        }
        if (!disposed && shellPort && coalesceQueue.length > 0) {
          flushCoalescedQueue();
        }
        return;
      }

      recordWindowTimestamp(now);
      enqueueMessage(message);
      if (!microtaskScheduled && !isFlushing) {
        microtaskScheduled = true;
        scheduleMicrotask(flushCoalescedQueue);
      }
    }

    function bindShellPort(port) {
      if (shellPort && typeof shellPort.close === 'function') {
        try {
          shellPort.onmessage = null;
          shellPort.close();
        } catch {
          // Ignore close errors
        }
      }
      shellPort = port || null;
      if (shellPort) {
        shellPort.onmessage = function onShellMessage(event) {
          handleShellMessage(event ? event.data : null);
        };
        if (typeof shellPort.start === 'function') {
          shellPort.start();
        }
        if (coalesceQueue.length > 0 && !isFlushing) {
          flushCoalescedQueue();
        }
      }
    }

    function handleShellMessage(msg) {
      if (!msg || typeof msg !== 'object' || disposed) return;
      stats.receivedFromShell += 1;
      if (typeof appEventHandler === 'function') {
        const result = appEventHandler(msg);
        if (result && typeof result === 'object') {
          commitScene(result.scene || result, result.damageRects || []);
        }
      }
      if (msg.type === 'input_event' || msg.type === 'chrome_state' || msg.type === 'scroll_sync') {
        postHost({ type: 'tenant_shell_event', event: msg });
      }
    }

    function commitScene(scene, damageRects, meta, explicitCommitId) {
      const commitId =
        typeof explicitCommitId === 'number' && Number.isFinite(explicitCommitId)
          ? explicitCommitId
          : commitSeq + 1;
      if (commitId > commitSeq) commitSeq = commitId;
      stats.commitsProcessed += 1;
      const commit = {
        type: 'scene_commit',
        commitId: commitId,
        scene: scene,
        damageRects: Array.isArray(damageRects) ? damageRects : [],
        viewport: { ...viewport },
        meta: meta || null,
        timestamp: nowFn(),
      };
      sendToShell(commit);
      return commit;
    }

    function getStats() {
      const now = nowFn();
      pruneWindow(now);
      return {
        threshold: threshold,
        windowMs: windowMs,
        windowCount: windowTimestamps.length,
        pendingCoalesced: coalesceQueue.length,
        totalSent: stats.totalSent,
        immediateSent: stats.immediateSent,
        coalescedBatches: stats.coalescedBatches,
        coalescedMessages: stats.coalescedMessages,
        maxBatchSize: stats.maxBatchSize,
        droppedCount: stats.droppedCount,
        receivedFromShell: stats.receivedFromShell,
        commitsProcessed: stats.commitsProcessed,
        shellBound: Boolean(shellPort),
        disposed: disposed,
      };
    }

    function handleHostMessage(msg, ports) {
      if (!msg || typeof msg !== 'object' || disposed) return;

      if (msg.type === 'init') {
        if (typeof msg.threshold === 'number' && msg.threshold > 0) threshold = msg.threshold;
        if (typeof msg.windowMs === 'number' && msg.windowMs > 0) windowMs = msg.windowMs;
        if (typeof msg.maxQueueSize === 'number' && msg.maxQueueSize > 0) maxQueueSize = msg.maxQueueSize;
        if (msg.viewport && typeof msg.viewport === 'object') {
          viewport = { ...viewport, ...msg.viewport };
        }
        postHost({ type: 'tenant_ready', threshold: threshold, windowMs: windowMs });
        return;
      }

      if (msg.type === 'bind_shell_port') {
        const port = (ports && ports[0]) || msg.port || null;
        bindShellPort(port);
        postHost({ type: 'tenant_shell_bound', ok: Boolean(shellPort) });
        return;
      }

      if (msg.type === 'set_backpressure_config') {
        if (typeof msg.threshold === 'number' && msg.threshold > 0) threshold = msg.threshold;
        if (typeof msg.windowMs === 'number' && msg.windowMs > 0) windowMs = msg.windowMs;
        if (typeof msg.maxQueueSize === 'number' && msg.maxQueueSize > 0) maxQueueSize = msg.maxQueueSize;
        postHost({ type: 'backpressure_config_updated', threshold: threshold, windowMs: windowMs });
        return;
      }

      if (msg.type === 'commit_scene') {
        commitScene(msg.scene, msg.damageRects, msg.meta, msg.commitId);
        return;
      }

      if (msg.type === 'app_message' || msg.type === 'dispatch_event') {
        sendToShell(msg.payload || msg);
        return;
      }

      if (msg.type === 'flush') {
        flushCoalescedQueue();
        return;
      }

      if (msg.type === 'get_stats') {
        postHost({ type: 'tenant_stats', requestId: msg.requestId || null, stats: getStats() });
        return;
      }

      if (msg.type === 'dispose') {
        dispose();
        postHost({ type: 'tenant_disposed' });
      }
    }

    function setAppEventHandler(fn) {
      appEventHandler = typeof fn === 'function' ? fn : null;
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      coalesceQueue.length = 0;
      windowTimestamps.length = 0;
      if (shellPort && typeof shellPort.close === 'function') {
        try {
          shellPort.onmessage = null;
          shellPort.close();
        } catch {
          // Ignore close errors
        }
      }
      shellPort = null;
    }

    return {
      bindShellPort: bindShellPort,
      sendToShell: sendToShell,
      commitScene: commitScene,
      flushCoalescedQueue: flushCoalescedQueue,
      handleHostMessage: handleHostMessage,
      handleShellMessage: handleShellMessage,
      setAppEventHandler: setAppEventHandler,
      getStats: getStats,
      dispose: dispose,
    };
  }

  const nowImpl =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? function () {
          return performance.now();
        }
      : function () {
          return Date.now();
        };

  const microtaskImpl =
    typeof queueMicrotask === 'function'
      ? queueMicrotask
      : function (fn) {
          Promise.resolve().then(fn);
        };

  const postHostImpl = function (msg, transfer) {
    if (typeof globalScope.postMessage === 'function') {
      if (transfer) {
        globalScope.postMessage(msg, transfer);
      } else {
        globalScope.postMessage(msg);
      }
    }
  };

  const runtime = createTenantRuntime(postHostImpl, nowImpl, microtaskImpl);

  globalScope.onmessage = function onHostMessage(event) {
    runtime.handleHostMessage(event ? event.data : null, event ? event.ports : null);
  };

  globalScope.__OPENPEACH_TENANT_INTERNALS__ = {
    DEFAULT_THRESHOLD: DEFAULT_THRESHOLD,
    DEFAULT_WINDOW_MS: DEFAULT_WINDOW_MS,
    createTenantRuntime: createTenantRuntime,
    runtime: runtime,
  };
})(typeof self !== 'undefined' ? self : globalThis);
