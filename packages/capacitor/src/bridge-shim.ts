export interface CapacitorBridgeShimOptions {
  appId: string;
  appName: string;
  platform?: 'ios' | 'android';
  safeArea?: { top: number; bottom: number; left: number; right: number };
  colorScheme?: 'light' | 'dark';
  pluginsConfig?: Record<string, Record<string, unknown>>;
}

function escapeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Clean-room MIT Capacitor JS Bridge Shim injected into `<head>` when running or
 * statically exporting a Capacitor app inside OpenPeach's WebView stage.
 */
export function buildCapacitorBridgeShimScript(opts: CapacitorBridgeShimOptions): string {
  const initial = {
    appId: opts.appId,
    appName: opts.appName,
    platform: opts.platform ?? 'ios',
    safeArea: opts.safeArea ?? { top: 59, bottom: 34, left: 0, right: 0 },
    colorScheme: opts.colorScheme ?? 'light',
    pluginsConfig: opts.pluginsConfig ?? {},
  };

  return `(function () {
  if (window.__OPENPEACH_CAPACITOR_SHIM__) return;
  window.__OPENPEACH_CAPACITOR_SHIM__ = true;

  // Lock document.baseURI to the initial app mount directory so SPA history.pushState
  // route changes (e.g. /os/login) do not break relative ./assets/ chunk or font URLs,
  // and normalize the initial iframe mount path (.../app/index.html) to '/' so
  // Vue Router / React Router / Angular Router match root routes as on capacitor://localhost/.
  try {
    if (typeof document !== 'undefined' && document.head && typeof location !== 'undefined') {
      var resolvedBase = new URL('./', location.href).href;
      var baseEl = document.querySelector('base');
      if (!baseEl) {
        baseEl = document.createElement('base');
        document.head.insertBefore(baseEl, document.head.firstChild);
      }
      baseEl.setAttribute('href', resolvedBase);
      if (
        typeof history !== 'undefined' &&
        typeof history.replaceState === 'function' &&
        /\\/(?:app|__capacitor_app__)\\/index\\.html$/.test(location.pathname)
      ) {
        history.replaceState(history.state, '', '/' + (location.search || '') + (location.hash || ''));
      }

      // Rewrite root-absolute URLs ('/assets/...', origin + '/assets/...') inside fetch, XHR,
      // and dynamically appended <link>/<script> elements so Capacitor apps hosted under a
      // preview subpath (e.g. /previews/<id>/app/) resolve local assets as if at origin root.
      var appOrigin = location.origin;
      var basePath = new URL(resolvedBase).pathname;
      if (basePath && basePath !== '/') {
        var rewriteAppUrl = function (raw) {
          if (typeof raw !== 'string' || !raw) return raw;
          if (raw.charAt(0) === '/' && raw.charAt(1) !== '/') {
            if (raw.indexOf(basePath) === 0) return raw;
            return resolvedBase + raw.slice(1);
          }
          if (appOrigin && raw.indexOf(appOrigin + '/') === 0 && raw.indexOf(resolvedBase) !== 0) {
            return resolvedBase + raw.slice(appOrigin.length + 1);
          }
          return raw;
        };

        if (typeof window.fetch === 'function') {
          var origFetch = window.fetch.bind(window);
          window.fetch = function (input, init) {
            if (typeof input === 'string') {
              return origFetch(rewriteAppUrl(input), init);
            }
            if (input && typeof input === 'object' && typeof input.url === 'string') {
              var nextUrl = rewriteAppUrl(input.url);
              if (nextUrl !== input.url && typeof Request === 'function') {
                return origFetch(new Request(nextUrl, input), init);
              }
            }
            return origFetch(input, init);
          };
        }

        if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype && XMLHttpRequest.prototype.open) {
          var origOpen = XMLHttpRequest.prototype.open;
          XMLHttpRequest.prototype.open = function (method, url) {
            var args = Array.prototype.slice.call(arguments);
            if (typeof url === 'string') args[1] = rewriteAppUrl(url);
            return origOpen.apply(this, args);
          };
        }

        var patchNodeUrl = function (node) {
          if (!node || node.nodeType !== 1) return;
          var tag = node.tagName;
          if (tag === 'LINK' && typeof node.href === 'string') {
            var nh = rewriteAppUrl(node.href);
            if (nh !== node.href) node.href = nh;
          } else if ((tag === 'SCRIPT' || tag === 'IMG') && typeof node.src === 'string') {
            var ns = rewriteAppUrl(node.src);
            if (ns !== node.src) node.src = ns;
          }
        };
        if (typeof Node !== 'undefined' && Node.prototype) {
          var origAppend = Node.prototype.appendChild;
          Node.prototype.appendChild = function (child) {
            patchNodeUrl(child);
            return origAppend.call(this, child);
          };
          var origInsert = Node.prototype.insertBefore;
          Node.prototype.insertBefore = function (child, ref) {
            patchNodeUrl(child);
            return origInsert.call(this, child, ref);
          };
        }
      }
    }
  } catch (_) {}

  var state = ${escapeInlineJson(initial)};
  var mockState = {
    network: { connected: true, connectionType: 'wifi' },
    geolocation: { latitude: 37.5665, longitude: 126.9780, accuracy: 12 },
    purchases: { entitled: false, products: [{ identifier: 'premium', priceString: '$4.99', price: 4.99, currencyCode: 'USD', title: 'Premium' }] },
    notifications: [],
    files: {}
  };
  var listeners = Object.create(null);

  function emitHostEvent(plugin, method, payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({
          type: 'openpeach:bridge-event',
          framework: 'capacitor',
          plugin: plugin,
          method: method,
          payload: payload || {},
          ts: Date.now()
        }, '*');
      }
    } catch (_) {}
  }

  function applySafeAreaAndTheme() {
    var root = document.documentElement;
    if (!root) return;
    var sa = state.safeArea || { top: 0, bottom: 0, left: 0, right: 0 };
    root.style.setProperty('--openpeach-safe-top', sa.top + 'px');
    root.style.setProperty('--openpeach-safe-bottom', sa.bottom + 'px');
    root.style.setProperty('--openpeach-safe-left', sa.left + 'px');
    root.style.setProperty('--openpeach-safe-right', sa.right + 'px');
    root.setAttribute('data-openpeach-platform', state.platform || 'ios');
    root.setAttribute('data-openpeach-theme', state.colorScheme || 'light');
  }

  function addPluginListener(pluginName, eventName, cb) {
    var key = pluginName + ':' + eventName;
    if (!listeners[key]) listeners[key] = [];
    listeners[key].push(cb);
    var handle = {
      remove: function () {
        listeners[key] = (listeners[key] || []).filter(function (fn) { return fn !== cb; });
        return Promise.resolve();
      }
    };
    return Promise.resolve(handle);
  }

  function notifyPluginListeners(pluginName, eventName, data) {
    var key = pluginName + ':' + eventName;
    var list = listeners[key] || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (_) {}
    }
  }

  function makePlugin(name, impl) {
    var base = Object.assign({
      addListener: function (eventName, cb) { return addPluginListener(name, eventName, cb); },
      removeAllListeners: function () {
        var prefix = name + ':';
        Object.keys(listeners).forEach(function (k) {
          if (k.indexOf(prefix) === 0) delete listeners[k];
        });
        return Promise.resolve();
      }
    }, impl || {});
    return new Proxy(base, {
      get: function (target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string' && prop !== 'then') {
          return function () {
            var args = Array.prototype.slice.call(arguments);
            emitHostEvent(name, prop, { args: args });
            return Promise.resolve({});
          };
        }
        return undefined;
      }
    });
  }

  var Plugins = {
    App: makePlugin('App', {
      getInfo: function () { return Promise.resolve({ name: state.appName, id: state.appId, build: '1', version: '1.0.0' }); },
      getState: function () { return Promise.resolve({ isActive: true }); },
      getLaunchUrl: function () { return Promise.resolve({ url: window.location.href }); },
      exitApp: function () { emitHostEvent('App', 'exitApp', {}); return Promise.resolve(); },
      minimizeApp: function () { emitHostEvent('App', 'minimizeApp', {}); return Promise.resolve(); }
    }),
    StatusBar: makePlugin('StatusBar', {
      setStyle: function (opts) { emitHostEvent('StatusBar', 'setStyle', opts); return Promise.resolve(); },
      setBackgroundColor: function (opts) { emitHostEvent('StatusBar', 'setBackgroundColor', opts); return Promise.resolve(); },
      setOverlaysWebView: function (opts) { emitHostEvent('StatusBar', 'setOverlaysWebView', opts); return Promise.resolve(); },
      show: function () { emitHostEvent('StatusBar', 'show', {}); return Promise.resolve(); },
      hide: function () { emitHostEvent('StatusBar', 'hide', {}); return Promise.resolve(); },
      getInfo: function () { return Promise.resolve({ visible: true, style: state.colorScheme === 'dark' ? 'DARK' : 'LIGHT', overlays: false }); }
    }),
    SplashScreen: makePlugin('SplashScreen', {
      show: function (opts) { emitHostEvent('SplashScreen', 'show', opts); return Promise.resolve(); },
      hide: function (opts) { emitHostEvent('SplashScreen', 'hide', opts); return Promise.resolve(); }
    }),
    Haptics: makePlugin('Haptics', {
      impact: function (opts) { emitHostEvent('Haptics', 'impact', opts); return Promise.resolve(); },
      notification: function (opts) { emitHostEvent('Haptics', 'notification', opts); return Promise.resolve(); },
      vibrate: function (opts) { emitHostEvent('Haptics', 'vibrate', opts); return Promise.resolve(); },
      selectionStart: function () { emitHostEvent('Haptics', 'selectionStart', {}); return Promise.resolve(); },
      selectionChanged: function () { emitHostEvent('Haptics', 'selectionChanged', {}); return Promise.resolve(); },
      selectionEnd: function () { emitHostEvent('Haptics', 'selectionEnd', {}); return Promise.resolve(); }
    }),
    LocalNotifications: makePlugin('LocalNotifications', {
      checkPermissions: function () { return Promise.resolve({ display: 'granted' }); },
      requestPermissions: function () { return Promise.resolve({ display: 'granted' }); },
      schedule: function (opts) {
        var list = (opts && opts.notifications) || [];
        mockState.notifications = mockState.notifications.concat(list);
        emitHostEvent('LocalNotifications', 'schedule', { count: list.length });
        return Promise.resolve({ notifications: list.map(function (n) { return { id: n.id }; }) });
      },
      getPending: function () { return Promise.resolve({ notifications: mockState.notifications.slice() }); },
      cancel: function (opts) {
        var ids = ((opts && opts.notifications) || []).map(function (n) { return n.id; });
        mockState.notifications = mockState.notifications.filter(function (n) { return ids.indexOf(n.id) === -1; });
        return Promise.resolve();
      }
    }),
    Filesystem: makePlugin('Filesystem', {
      readFile: function (opts) {
        var key = (opts && opts.path) || '';
        if (!(key in mockState.files)) return Promise.reject(new Error('File does not exist: ' + key));
        return Promise.resolve({ data: mockState.files[key] });
      },
      writeFile: function (opts) {
        var key = (opts && opts.path) || '';
        mockState.files[key] = (opts && opts.data) || '';
        emitHostEvent('Filesystem', 'writeFile', { path: key });
        return Promise.resolve({ uri: 'openpeach-fs://' + key });
      },
      deleteFile: function (opts) {
        var key = (opts && opts.path) || '';
        delete mockState.files[key];
        return Promise.resolve();
      },
      readdir: function () { return Promise.resolve({ files: Object.keys(mockState.files).map(function (name) { return { name: name, type: 'file', size: String(mockState.files[name]).length }; }) }); },
      checkPermissions: function () { return Promise.resolve({ publicStorage: 'granted' }); },
      requestPermissions: function () { return Promise.resolve({ publicStorage: 'granted' }); }
    }),
    Share: makePlugin('Share', {
      canShare: function () { return Promise.resolve({ value: true }); },
      share: function (opts) { emitHostEvent('Share', 'share', opts); return Promise.resolve({ activityType: 'openpeach.mock.share' }); }
    }),
    Network: makePlugin('Network', {
      getStatus: function () { return Promise.resolve(Object.assign({}, mockState.network)); }
    }),
    Camera: makePlugin('Camera', {
      checkPermissions: function () { return Promise.resolve({ camera: 'granted', photos: 'granted' }); },
      requestPermissions: function () { return Promise.resolve({ camera: 'granted', photos: 'granted' }); },
      getPhoto: function (opts) {
        emitHostEvent('Camera', 'getPhoto', opts);
        return Promise.resolve({
          format: 'png',
          saved: false,
          dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
        });
      }
    }),
    Geolocation: makePlugin('Geolocation', {
      checkPermissions: function () { return Promise.resolve({ location: 'granted', coarseLocation: 'granted' }); },
      requestPermissions: function () { return Promise.resolve({ location: 'granted', coarseLocation: 'granted' }); },
      getCurrentPosition: function () {
        var g = mockState.geolocation;
        return Promise.resolve({
          timestamp: Date.now(),
          coords: { latitude: g.latitude, longitude: g.longitude, accuracy: g.accuracy, altitude: null, altitudeAccuracy: null, heading: null, speed: null }
        });
      },
      watchPosition: function (_opts, cb) {
        if (typeof cb === 'function') {
          var g = mockState.geolocation;
          cb({ timestamp: Date.now(), coords: { latitude: g.latitude, longitude: g.longitude, accuracy: g.accuracy } });
        }
        return Promise.resolve('openpeach-geo-watch-1');
      },
      clearWatch: function () { return Promise.resolve(); }
    }),
    Purchases: makePlugin('Purchases', {
      configure: function (opts) { emitHostEvent('Purchases', 'configure', opts); return Promise.resolve(); },
      getCustomerInfo: function () {
        var active = mockState.purchases.entitled ? { premium: { isActive: true, identifier: 'premium' } } : {};
        return Promise.resolve({ customerInfo: { entitlements: { active: active, all: active }, activeSubscriptions: mockState.purchases.entitled ? ['premium'] : [] } });
      },
      getOfferings: function () {
        return Promise.resolve({ current: { identifier: 'default', availablePackages: mockState.purchases.products.map(function (p) {
          var product = Object.assign({ productCategory: 'NON_SUBSCRIPTION', productType: 'NON_CONSUMABLE', subscriptionPeriod: null }, p);
          return { identifier: p.identifier, packageType: p.packageType || 'LIFETIME', product: product };
        }) } });
      },
      addCustomerInfoUpdateListener: function (_opts, cb) {
        return addPluginListener('Purchases', 'customerInfo', cb).then(function () { return 'customerInfo'; });
      },
      purchasePackage: function (opts) {
        mockState.purchases.entitled = true;
        emitHostEvent('Purchases', 'purchasePackage', opts);
        return nativePlugins.Purchases.getCustomerInfo().then(function (result) {
          notifyPluginListeners('Purchases', 'customerInfo', result.customerInfo);
          return result;
        });
      },
      restorePurchases: function () {
        emitHostEvent('Purchases', 'restorePurchases', {});
        return nativePlugins.Purchases.getCustomerInfo();
      }
    }),
    Preferences: makePlugin('Preferences', {
      get: function (opts) {
        var val = null;
        try { val = window.localStorage.getItem('openpeach_cap_pref_' + (opts && opts.key)); } catch (_) {}
        return Promise.resolve({ value: val });
      },
      set: function (opts) {
        try { window.localStorage.setItem('openpeach_cap_pref_' + (opts && opts.key), String((opts && opts.value) ?? '')); } catch (_) {}
        return Promise.resolve();
      },
      remove: function (opts) {
        try { window.localStorage.removeItem('openpeach_cap_pref_' + (opts && opts.key)); } catch (_) {}
        return Promise.resolve();
      },
      clear: function () { return Promise.resolve(); },
      keys: function () { return Promise.resolve({ keys: [] }); }
    }),
    Device: makePlugin('Device', {
      getId: function () { return Promise.resolve({ identifier: 'openpeach-sim-device' }); },
      getInfo: function () {
        return Promise.resolve({
          model: state.platform === 'android' ? 'Pixel 9' : 'iPhone 17 Pro',
          platform: state.platform || 'ios',
          operatingSystem: state.platform || 'ios',
          osVersion: state.platform === 'android' ? '15' : '27.0',
          manufacturer: state.platform === 'android' ? 'Google' : 'Apple',
          isVirtual: true,
          webViewVersion: '132.0'
        });
      },
      getLanguageCode: function () { return Promise.resolve({ value: (navigator.language || 'en').slice(0, 2) }); }
    }),
    Keyboard: makePlugin('Keyboard', {
      show: function () { return Promise.resolve(); },
      hide: function () { return Promise.resolve(); },
      setAccessoryBarVisible: function () { return Promise.resolve(); },
      setScroll: function () { return Promise.resolve(); }
    }),
    Browser: makePlugin('Browser', {
      open: function (opts) { emitHostEvent('Browser', 'open', opts); return Promise.resolve(); },
      close: function () { emitHostEvent('Browser', 'close', {}); return Promise.resolve(); }
    }),
    FirebaseMessaging: makePlugin('FirebaseMessaging', {
      checkPermissions: function () { return Promise.resolve({ receive: 'granted' }); },
      requestPermissions: function () { return Promise.resolve({ receive: 'granted' }); },
      getToken: function () { return Promise.resolve({ token: 'openpeach-mock-fcm-token' }); }
    })
  };

  var pluginProxy = new Proxy(Plugins, {
    get: function (target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'string') {
        target[prop] = makePlugin(prop, {});
        return target[prop];
      }
      return undefined;
    }
  });

  // Bundled @capacitor/core replaces getPlatform/registerPlugin on window.Capacitor. These are the
  // hooks it reads instead: the platform name, and the plugins that have a native side.
  window.CapacitorCustomPlatform = {
    get name() { return state.platform || 'ios'; },
    plugins: {}
  };
  var pluginHeaders = Object.keys(Plugins).map(function (name) {
    var methods = Object.keys(Plugins[name]).filter(function (key) { return typeof Plugins[name][key] === 'function'; });
    return {
      name: name,
      methods: methods.concat('removeListener').map(function (method) {
        return { name: method, rtype: /^(watchPosition|add\\w*Listener)$/.test(method) ? 'callback' : 'promise' };
      })
    };
  });
  // @capacitor/core overwrites window.Capacitor.Plugins entries with its own proxies.
  var nativePlugins = Object.assign({}, Plugins);
  var listenerHandles = Object.create(null);
  var nextListenerId = 0;

  function nativePromise(pluginName, method, options) {
    if (method === 'removeListener') {
      var handle = listenerHandles[options.callbackId];
      delete listenerHandles[options.callbackId];
      return handle ? handle.remove() : Promise.resolve();
    }
    return nativePlugins[pluginName][method](options);
  }

  function nativeCallback(pluginName, method, options, callback) {
    // Plugins such as Purchases take the callback as their only argument.
    if (typeof options === 'function') { callback = options; options = {}; }
    if (method !== 'addListener') return nativePlugins[pluginName][method](options, callback);
    return nativePlugins[pluginName].addListener(options.eventName, callback).then(function (handle) {
      var id = String(++nextListenerId);
      listenerHandles[id] = handle;
      return id;
    });
  }

  window.Capacitor = {
    PluginHeaders: pluginHeaders,
    nativePromise: nativePromise,
    nativeCallback: nativeCallback,
    isNativePlatform: function () { return true; },
    getPlatform: function () { return state.platform || 'ios'; },
    isPluginAvailable: function (name) { return typeof name === 'string' && name.length > 0; },
    convertFileSrc: function (filePath) { return filePath; },
    Plugins: pluginProxy,
    registerPlugin: function (pluginName, implementations) {
      if (pluginName in Plugins) return Plugins[pluginName];
      if (implementations && typeof implementations.web === 'function') {
        try {
          var instance = implementations.web();
          if (instance) return instance;
        } catch (_) {}
      }
      Plugins[pluginName] = makePlugin(pluginName, {});
      return Plugins[pluginName];
    }
  };

  // <base> points at the mount directory, so a plain '#route' link would reload the page.
  document.addEventListener('click', function (ev) {
    var link = ev.target && ev.target.closest && ev.target.closest('a[href^="#"]');
    if (!link || link.target || ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    ev.preventDefault();
    location.hash = link.getAttribute('href');
  });

  window.addEventListener('message', function (ev) {
    var msg = ev && ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'openpeach:host-state') {
      if (msg.platform === 'ios' || msg.platform === 'android') state.platform = msg.platform;
      if (msg.safeArea) state.safeArea = msg.safeArea;
      if (msg.colorScheme === 'light' || msg.colorScheme === 'dark') state.colorScheme = msg.colorScheme;
      if (msg.network) {
        mockState.network = Object.assign(mockState.network, msg.network);
        notifyPluginListeners('Network', 'networkStatusChange', Object.assign({}, mockState.network));
      }
      if (msg.geolocation) {
        mockState.geolocation = Object.assign(mockState.geolocation, msg.geolocation);
      }
      if (msg.purchases) {
        mockState.purchases = Object.assign(mockState.purchases, msg.purchases);
      }
      applySafeAreaAndTheme();
    }
  });

  applySafeAreaAndTheme();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applySafeAreaAndTheme, { once: true });
  }
})();`;
}

/**
 * A desktop browser reports 0 for `env(safe-area-inset-*)`, so app styles read the
 * device insets the shim sets on the document root instead.
 */
export function rewriteSafeAreaEnv(source: string): string {
  return source.replace(/\benv\(\s*safe-area-inset-(top|bottom|left|right)\b/g, 'var(--openpeach-safe-$1');
}

export function buildCapacitorBridgeShimTag(opts: CapacitorBridgeShimOptions): string {
  return `<script data-openpeach-capacitor-shim="1">${buildCapacitorBridgeShimScript(opts)}</script>`;
}

/**
 * Injects the Capacitor Bridge Shim right after `<head>` (or at start of document)
 * and rewrites root-relative `/assets/...` or `<base href="/">` references when
 * exporting into a subpath-safe static bundle.
 */
export function injectCapacitorShimIntoHtml(
  html: string,
  opts: CapacitorBridgeShimOptions,
  rewriteRootRelative = false
): string {
  const tag = buildCapacitorBridgeShimTag(opts);
  let out = rewriteSafeAreaEnv(html);
  if (rewriteRootRelative) {
    out = out.replace(/<base\s+href=["']\/["']\s*\/?>/i, '<base href="./" />');
    // Rewrite root-relative src="/..." and href="/..." (excluding protocol-relative "//..." and anchor links)
    out = out.replace(
      /(\b(?:src|href)=["'])\/(?!\/)([^"']+["'])/gi,
      '$1./$2'
    );
  }
  if (/<head(\s[^>]*)?>/i.test(out)) {
    return out.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${tag}`);
  }
  return `${tag}\n${out}`;
}
