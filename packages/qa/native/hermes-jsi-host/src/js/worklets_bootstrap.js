(function(g, recordCall, recordNoop) {
  if (g.__workletsModuleProxy) return;

  const featureFlags = new Map();
  const customSerializables = [];
  const unpackers = [];
  const wrap = (v) => ({ __serializable: true, value: v });
  const unwrap = (v) => (v && typeof v === 'object' && v.__serializable ? v.value : v);

  function unimplemented(method) {
    recordCall('worklets', 'WorkletsProxy', method, false, 'called -> throwing Error');
    throw new Error('OpenPeach JSI Host: unimplemented WorkletsProxy method ' + method);
  }

  const proxy = {
    loadUnpackersWithCode(...args) {
      // react-native-worklets@0.13.0 WorkletsModuleProxy.cpp: stores (code, location, sourceMap) triplets for worklet runtime init.
      recordCall('worklets', 'WorkletsProxy', 'loadUnpackersWithCode', true, 'argc=' + args.length);
      for (let i = 0; i + 2 < args.length; i += 3) {
        unpackers.push({ code: String(args[i] || ''), location: String(args[i + 1] || ''), sourceMap: String(args[i + 2] || '') });
      }
    },
    loadUnpackersWithBytecode(...args) {
      recordCall('worklets', 'WorkletsProxy', 'loadUnpackersWithBytecode', true, 'argc=' + args.length);
      for (let i = 0; i < args.length; i++) {
        unpackers.push({ bytecode: args[i] });
      }
    },
    createSerializableImport(source, imported) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableImport', true, String(source));
      return wrap({ source, imported });
    },
    createSerializableString(s) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableString', true, '');
      return wrap(s);
    },
    createSerializableNumber(n) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableNumber', true, '');
      return wrap(n);
    },
    createSerializableBoolean(b) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableBoolean', true, '');
      return wrap(b);
    },
    createSerializableBigInt(bi) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableBigInt', true, '');
      return wrap(bi);
    },
    createSerializableUndefined() {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableUndefined', true, '');
      return wrap(undefined);
    },
    createSerializableNull() {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableNull', true, '');
      return wrap(null);
    },
    createSerializableTurboModuleLike(props, proto) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableTurboModuleLike', true, '');
      return wrap({ props, proto });
    },
    createSerializableObject(obj) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableObject', true, '');
      return wrap(obj);
    },
    createSerializableHostObject(obj) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableHostObject', true, '');
      return wrap(obj);
    },
    createSerializableArray(arr) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableArray', true, '');
      return wrap(arr);
    },
    createSerializableArrayBuffer(buf) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableArrayBuffer', true, '');
      return wrap(buf);
    },
    createSerializableMap(keys, values) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableMap', true, '');
      const m = new Map();
      if (Array.isArray(keys) && Array.isArray(values)) {
        for (let i = 0; i < keys.length; i++) m.set(keys[i], values[i]);
      }
      return wrap(m);
    },
    createSerializableSet(values) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableSet', true, '');
      return wrap(new Set(values));
    },
    createSerializableError(name, message, stack) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableError', true, String(name));
      const e = new Error(message);
      e.name = name;
      if (stack) e.stack = stack;
      return wrap(e);
    },
    createSerializableRegExp(pattern, flags) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableRegExp', true, '');
      return wrap(new RegExp(pattern, flags));
    },
    createSerializableArrayBufferView(_typeName, buffer) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableArrayBufferView', true, String(_typeName));
      return wrap(buffer);
    },
    createSerializableNonWorkletFunction(fn) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableNonWorkletFunction', true, '');
      return wrap(fn);
    },
    createSerializableWorklet(w) {
      recordCall('worklets', 'WorkletsProxy', 'createSerializableWorklet', true, '');
      return wrap(w);
    },
    createCustomSerializable(data) {
      recordCall('worklets', 'WorkletsProxy', 'createCustomSerializable', true, '');
      return wrap(data);
    },
    registerCustomSerializable(determine, pack, unpack, typeId) {
      recordCall('worklets', 'WorkletsProxy', 'registerCustomSerializable', true, String(typeId));
      customSerializables.push({ determine, pack, unpack, typeId });
    },
    createShareable(_hostRuntimeId, initial, _initSync, _hostDecorator, guestDecorator) {
      recordCall('worklets', 'WorkletsProxy', 'createShareable', true, '');
      const unwrappedInit = unwrap(initial);
      const hasGuestDecorator = Boolean(unwrap(guestDecorator));
      // react-native-worklets@0.13.0: __shareableGuestUnpacker always sets `.isHost`
      // on the returned handle object and invokes guestDecorator if provided.
      if (hasGuestDecorator || !unwrappedInit || typeof unwrappedInit !== 'object') {
        return {};
      }
      return unwrappedInit;
    },
    createSynchronizable(val) {
      recordCall('worklets', 'WorkletsProxy', 'createSynchronizable', true, '');
      return { __synchronizable: true, __locked: false, value: unwrap(val) };
    },
    synchronizableGetDirty(ref) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableGetDirty', true, '');
      return ref ? ref.value : undefined;
    },
    synchronizableGetBlocking(ref) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableGetBlocking', true, '');
      return ref ? ref.value : undefined;
    },
    synchronizableSetBlocking(ref, val) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableSetBlocking', true, '');
      if (ref) ref.value = unwrap(val);
    },
    synchronizableSetDirty(ref, val) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableSetDirty', true, '');
      if (ref) ref.value = unwrap(val);
    },
    synchronizableLock(ref) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableLock', true, '');
      if (!ref) throw new Error('WorkletsProxy.synchronizableLock: missing synchronizable reference');
      ref.__locked = true;
    },
    synchronizableUnlock(ref) {
      recordCall('worklets', 'WorkletsProxy', 'synchronizableUnlock', true, '');
      if (!ref) throw new Error('WorkletsProxy.synchronizableUnlock: missing synchronizable reference');
      ref.__locked = false;
    },
    scheduleOnRN(fn, args) {
      recordCall('worklets', 'WorkletsProxy', 'scheduleOnRN', true, '');
      const target = unwrap(fn);
      const a = unwrap(args);
      if (typeof target === 'function') {
        setTimeout(() => target.apply(null, Array.isArray(a) ? a : []), 0);
      }
    },
    scheduleOnUI(workletsArr, argsArr) {
      recordCall('worklets', 'WorkletsProxy', 'scheduleOnUI', true, '');
      const ws = unwrap(workletsArr);
      const as = unwrap(argsArr);
      if (Array.isArray(ws)) {
        for (let i = 0; i < ws.length; i++) {
          const fn = unwrap(ws[i]);
          if (typeof fn === 'function') {
            const a = Array.isArray(as) ? unwrap(as[i]) : [];
            setTimeout(() => fn.apply(null, Array.isArray(a) ? a : []), 0);
          }
        }
      }
    },
    runOnUISync(worklet) {
      recordCall('worklets', 'WorkletsProxy', 'runOnUISync', true, '');
      const fn = unwrap(worklet);
      return typeof fn === 'function' ? fn() : undefined;
    },
    createWorkletRuntime() {
      unimplemented('createWorkletRuntime');
    },
    scheduleOnRuntime() {
      unimplemented('scheduleOnRuntime');
    },
    scheduleOnRuntimeWithId() {
      unimplemented('scheduleOnRuntimeWithId');
    },
    runOnRuntimeSync() {
      unimplemented('runOnRuntimeSync');
    },
    runOnRuntimeSyncWithId() {
      unimplemented('runOnRuntimeSyncWithId');
    },
    handlePromise(resolveOrReject, valueOrError) {
      recordCall('worklets', 'WorkletsProxy', 'handlePromise', true, '');
      const fn = unwrap(resolveOrReject);
      if (typeof fn === 'function') fn(unwrap(valueOrError));
    },
    reportFatalErrorOnJS(message, stack, name) {
      recordCall('worklets', 'WorkletsProxy', 'reportFatalErrorOnJS', true, String(message));
      const err = new Error(message);
      err.name = name || 'WorkletError';
      err.stack = stack;
      throw err;
    },
    getStaticFeatureFlag(name) {
      recordCall('worklets', 'WorkletsProxy', 'getStaticFeatureFlag', true, String(name));
      return featureFlags.get(name) ?? false;
    },
    setDynamicFeatureFlag(name, value) {
      recordCall('worklets', 'WorkletsProxy', 'setDynamicFeatureFlag', true, String(name) + '=' + Boolean(value));
      featureFlags.set(name, Boolean(value));
    },
    getCurrentThreadId() {
      recordCall('worklets', 'WorkletsProxy', 'getCurrentThreadId', true, '');
      return 'js';
    },
    getUIRuntimeHolder() {
      recordCall('worklets', 'WorkletsProxy', 'getUIRuntimeHolder', true, '');
      return {};
    },
    getUISchedulerHolder() {
      recordCall('worklets', 'WorkletsProxy', 'getUISchedulerHolder', true, '');
      return {};
    },
  };

  g.__workletsModuleProxy = proxy;
  g._WORKLETS_VERSION_CPP = '0.13.0';
})
