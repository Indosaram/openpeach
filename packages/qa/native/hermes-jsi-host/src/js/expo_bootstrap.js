(function(expo, recordCall) {
  class EventEmitter {
    constructor() {
      this.__listeners = new Map();
    }
    addListener(eventName, listener) {
      recordCall('expo', 'EventEmitter', 'addListener', true, String(eventName));
      let set = this.__listeners.get(eventName);
      if (!set) {
        set = new Set();
        this.__listeners.set(eventName, set);
      }
      set.add(listener);
      return {
        remove: () => {
          set.delete(listener);
        },
      };
    }
    removeListener(eventName, listener) {
      recordCall('expo', 'EventEmitter', 'removeListener', true, String(eventName));
      const set = this.__listeners.get(eventName);
      if (set) set.delete(listener);
    }
    removeAllListeners(eventName) {
      recordCall('expo', 'EventEmitter', 'removeAllListeners', true, eventName === undefined ? '*' : String(eventName));
      if (eventName === undefined) this.__listeners.clear();
      else this.__listeners.delete(eventName);
    }
    emit(eventName, ...args) {
      recordCall('expo', 'EventEmitter', 'emit', true, String(eventName));
      const set = this.__listeners.get(eventName);
      if (!set) return;
      for (const fn of Array.from(set)) fn(...args);
    }
    listenerCount(eventName) {
      recordCall('expo', 'EventEmitter', 'listenerCount', true, String(eventName));
      const set = this.__listeners.get(eventName);
      return set ? set.size : 0;
    }
  }

  class SharedObject extends EventEmitter {
    constructor() {
      super();
      this.__released = false;
    }
    release() {
      recordCall('expo', 'SharedObject', 'release', true, '');
      this.__released = true;
      this.removeAllListeners();
    }
  }

  class SharedRef extends SharedObject {
    constructor() {
      super();
      this.nativeRefType = 'unknown';
    }
  }

  class NativeModule extends EventEmitter {}

  expo.EventEmitter = EventEmitter;
  expo.SharedObject = SharedObject;
  expo.SharedRef = SharedRef;
  expo.NativeModule = NativeModule;
  expo.uuidv4 = function() {
    recordCall('expo', 'expo', 'uuidv4', true, '');
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  };
})
