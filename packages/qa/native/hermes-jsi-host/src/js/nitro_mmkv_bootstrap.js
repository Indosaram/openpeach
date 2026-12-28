(function(g, initialBaseDir, recordCall, recordNoop) {
  if (g.NitroModulesProxy) return;

  let currentBaseDir = initialBaseDir;
  let mmkvInitialized = false;
  const stores = new Map();

  function unimplemented(mod, method) {
    recordCall('nitro', mod, method, false, 'called -> throwing Error');
    throw new Error('OpenPeach JSI Host: unimplemented Nitro/MMKV method ' + mod + '.' + method);
  }

  function createMMKVInstance(config) {
    const id = (config && config.id) ? String(config.id) : 'mmkv.default';
    if (!stores.has(id)) stores.set(id, new Map());
    const map = stores.get(id);
    const listeners = new Set();
    let encrypted = Boolean(config && config.encryptionKey);
    const readOnly = Boolean(config && config.readOnly);

    function notify(key) {
      for (const fn of Array.from(listeners)) {
        try {
          fn(key);
        } catch (_) {}
      }
    }

    const inst = {
      id,
      get length() {
        return map.size;
      },
      get size() {
        let bytes = 0;
        for (const [k, v] of map.entries()) {
          bytes += k.length + (typeof v === 'string' ? v.length : 8);
        }
        return bytes;
      },
      get byteSize() {
        return this.size;
      },
      isReadOnly: readOnly,
      get isEncrypted() {
        return encrypted;
      },
      set(key, value) {
        recordCall('nitro', 'MMKV', 'set', true, id + ':' + String(key));
        if (!key) throw new Error('MMKV: key cannot be empty');
        if (readOnly) throw new Error('MMKV: instance is read-only');
        map.set(String(key), value);
        notify(String(key));
      },
      getBoolean(key) {
        recordCall('nitro', 'MMKV', 'getBoolean', true, id + ':' + String(key));
        const v = map.get(String(key));
        return typeof v === 'boolean' ? v : undefined;
      },
      getString(key) {
        recordCall('nitro', 'MMKV', 'getString', true, id + ':' + String(key));
        const v = map.get(String(key));
        return typeof v === 'string' ? v : undefined;
      },
      getNumber(key) {
        recordCall('nitro', 'MMKV', 'getNumber', true, id + ':' + String(key));
        const v = map.get(String(key));
        return typeof v === 'number' ? v : undefined;
      },
      getBuffer(key) {
        recordCall('nitro', 'MMKV', 'getBuffer', true, id + ':' + String(key));
        const v = map.get(String(key));
        return v instanceof ArrayBuffer ? v : undefined;
      },
      contains(key) {
        recordCall('nitro', 'MMKV', 'contains', true, id + ':' + String(key));
        return map.has(String(key));
      },
      remove(key) {
        recordCall('nitro', 'MMKV', 'remove', true, id + ':' + String(key));
        const existed = map.delete(String(key));
        if (existed) notify(String(key));
        return existed;
      },
      getAllKeys() {
        recordCall('nitro', 'MMKV', 'getAllKeys', true, id);
        return Array.from(map.keys());
      },
      clearAll() {
        recordCall('nitro', 'MMKV', 'clearAll', true, id);
        const keys = Array.from(map.keys());
        map.clear();
        for (const k of keys) notify(k);
      },
      recrypt(key) {
        recordCall('nitro', 'MMKV', 'recrypt', true, id);
        encrypted = Boolean(key);
      },
      encrypt(key) {
        recordCall('nitro', 'MMKV', 'encrypt', true, id);
        encrypted = Boolean(key);
      },
      decrypt() {
        recordCall('nitro', 'MMKV', 'decrypt', true, id);
        encrypted = false;
      },
      trim() {
        unimplemented('MMKV', 'trim');
      },
      checkContentChanged() {
        unimplemented('MMKV', 'checkContentChanged');
      },
      addOnValueChangedListener(cb) {
        recordCall('nitro', 'MMKV', 'addOnValueChangedListener', true, id);
        listeners.add(cb);
        return {
          remove: () => {
            listeners.delete(cb);
          },
        };
      },
      importAllFrom(other) {
        recordCall('nitro', 'MMKV', 'importAllFrom', true, id);
        let count = 0;
        if (other && typeof other.getAllKeys === 'function') {
          for (const k of other.getAllKeys()) {
            const s = other.getString(k);
            if (s !== undefined) {
              map.set(k, s);
              count++;
              continue;
            }
            const n = other.getNumber(k);
            if (n !== undefined) {
              map.set(k, n);
              count++;
              continue;
            }
            const b = other.getBoolean(k);
            if (b !== undefined) {
              map.set(k, b);
              count++;
              continue;
            }
          }
        }
        return count;
      },
    };
    return inst;
  }

  const mmkvFactory = {
    defaultMMKVInstanceId: 'mmkv.default',
    initializeMMKV(rootPath) {
      recordCall('nitro', 'MMKVFactory', 'initializeMMKV', true, rootPath ? String(rootPath) : '');
      if (rootPath) currentBaseDir = String(rootPath);
      mmkvInitialized = true;
    },
    createMMKV(cfg) {
      const id = (cfg && cfg.id) ? String(cfg.id) : 'mmkv.default';
      recordCall('nitro', 'MMKVFactory', 'createMMKV', true, id);
      return createMMKVInstance(cfg);
    },
    deleteMMKV(id) {
      recordCall('nitro', 'MMKVFactory', 'deleteMMKV', true, String(id));
      return stores.delete(String(id));
    },
    existsMMKV(id) {
      recordCall('nitro', 'MMKVFactory', 'existsMMKV', true, String(id));
      return stores.has(String(id));
    },
  };

  const mmkvPlatformContext = {
    getBaseDirectory() {
      recordCall('nitro', 'MMKVPlatformContext', 'getBaseDirectory', true, currentBaseDir);
      return currentBaseDir;
    },
    getAppGroupDirectory() {
      recordCall('nitro', 'MMKVPlatformContext', 'getAppGroupDirectory', true, '');
      return undefined;
    },
  };

  g.__nitroJsiCache = {};
  g.__nitroDispatcher = {};
  g.NitroModulesProxy = {
    version: '0.37.1',
    hasHybridObject(name) {
      const ok = name === 'MMKVFactory' || name === 'MMKVPlatformContext';
      recordCall('nitro', 'NitroModulesProxy', 'hasHybridObject', ok, String(name));
      return ok;
    },
    getAllHybridObjectNames() {
      recordCall('nitro', 'NitroModulesProxy', 'getAllHybridObjectNames', true, '');
      return ['MMKVFactory', 'MMKVPlatformContext'];
    },
    createHybridObject(name) {
      if (name === 'MMKVFactory') {
        recordCall('nitro', 'NitroModulesProxy', 'createHybridObject', true, 'MMKVFactory');
        return mmkvFactory;
      }
      if (name === 'MMKVPlatformContext') {
        recordCall('nitro', 'NitroModulesProxy', 'createHybridObject', true, 'MMKVPlatformContext');
        return mmkvPlatformContext;
      }
      recordCall('nitro', 'NitroModulesProxy', 'createHybridObject', false, String(name));
      throw new Error('OpenPeach JSI Host: unimplemented Nitro HybridObject ' + name);
    },
  };
})
