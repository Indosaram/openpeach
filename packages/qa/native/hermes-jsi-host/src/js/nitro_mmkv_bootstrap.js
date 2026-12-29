(function(g, initialBaseDir, recordCall, recordNoop, readStoreFn, writeStoreFn, deleteStoreFn) {
  if (g.NitroModulesProxy) return;

  let currentBaseDir = initialBaseDir;
  let mmkvInitialized = false;
  const stores = new Map();
  const lastSerialized = new Map();

  function persistStore(id, map) {
    if (typeof writeStoreFn !== 'function') return;
    const obj = {};
    for (const [k, v] of map.entries()) {
      if (typeof v === 'string') obj[k] = { t: 's', v };
      else if (typeof v === 'number') obj[k] = { t: 'n', v };
      else if (typeof v === 'boolean') obj[k] = { t: 'b', v };
      else if (v instanceof ArrayBuffer) {
        const bytes = new Uint8Array(v);
        const arr = [];
        for (let i = 0; i < bytes.length; i++) arr.push(bytes[i]);
        obj[k] = { t: 'buf', v: arr };
      }
    }
    const json = JSON.stringify(obj);
    lastSerialized.set(id, json);
    try { writeStoreFn(id, json); } catch (_) {}
  }

  function loadStore(id, map) {
    if (typeof readStoreFn !== 'function') return false;
    let raw = null;
    try { raw = readStoreFn(id); } catch (_) { return false; }
    if (typeof raw !== 'string' || raw.length === 0) return false;
    const changed = lastSerialized.get(id) !== raw;
    lastSerialized.set(id, raw);
    try {
      const obj = JSON.parse(raw);
      map.clear();
      if (obj && typeof obj === 'object') {
        for (const k of Object.keys(obj)) {
          const entry = obj[k];
          if (!entry || typeof entry !== 'object') continue;
          if (entry.t === 's' && typeof entry.v === 'string') map.set(k, entry.v);
          else if (entry.t === 'n' && typeof entry.v === 'number') map.set(k, entry.v);
          else if (entry.t === 'b' && typeof entry.v === 'boolean') map.set(k, entry.v);
          else if (entry.t === 'buf' && Array.isArray(entry.v)) {
            const u8 = new Uint8Array(entry.v);
            map.set(k, u8.buffer);
          }
        }
      }
    } catch (_) {}
    return changed;
  }

  function createMMKVInstance(config) {
    const id = (config && config.id) ? String(config.id) : 'mmkv.default';
    if (!stores.has(id)) {
      const m = new Map();
      loadStore(id, m);
      stores.set(id, m);
    }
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
          bytes += k.length + (typeof v === 'string' ? v.length : (v instanceof ArrayBuffer ? v.byteLength : 8));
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
        persistStore(id, map);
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
        if (existed) {
          persistStore(id, map);
          notify(String(key));
        }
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
        persistStore(id, map);
        for (const k of keys) notify(k);
      },
      recrypt(key) {
        recordCall('nitro', 'MMKV', 'recrypt', true, id);
        encrypted = Boolean(key);
        persistStore(id, map);
      },
      encrypt(key) {
        recordCall('nitro', 'MMKV', 'encrypt', true, id);
        encrypted = Boolean(key);
        persistStore(id, map);
      },
      decrypt() {
        recordCall('nitro', 'MMKV', 'decrypt', true, id);
        encrypted = false;
        persistStore(id, map);
      },
      trim() {
        recordCall('nitro', 'MMKV', 'trim', true, id);
        persistStore(id, map);
      },
      checkContentChanged() {
        recordCall('nitro', 'MMKV', 'checkContentChanged', true, id);
        return loadStore(id, map);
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
        persistStore(id, map);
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
      const key = String(id);
      recordCall('nitro', 'MMKVFactory', 'deleteMMKV', true, key);
      lastSerialized.delete(key);
      if (typeof deleteStoreFn === 'function') {
        try { deleteStoreFn(key); } catch (_) {}
      }
      return stores.delete(key);
    },
    existsMMKV(id) {
      const key = String(id);
      recordCall('nitro', 'MMKVFactory', 'existsMMKV', true, key);
      if (stores.has(key)) return true;
      if (typeof readStoreFn === 'function') {
        try { return readStoreFn(key) !== null; } catch (_) {}
      }
      return false;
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
