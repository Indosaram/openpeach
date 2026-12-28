(function(g, recordCall, recordNoop) {
  if (g.__reanimatedModuleProxy) return;

  let nextId = 1;
  const eventHandlers = new Map();
  const sensors = new Map();
  const keyboardListeners = new Map();
  const featureFlags = new Map();
  const viewStyles = new Map();
  const removableNodes = new Set();
  const exitingTags = new Map();
  const layoutAnimationBatches = [];
  let cssEventHandler = null;

  function unimplemented(method) {
    recordCall('reanimated', 'ReanimatedProxy', method, false, 'called -> throwing Error');
    throw new Error('OpenPeach JSI Host: unimplemented ReanimatedProxy method ' + method);
  }

  g.__reanimatedModuleProxy = {
    registerEventHandler(handler, eventName, tag) {
      const id = nextId++;
      recordCall('reanimated', 'ReanimatedProxy', 'registerEventHandler', true, String(eventName) + '@' + String(tag));
      eventHandlers.set(id, { handler, eventName, tag });
      return id;
    },
    unregisterEventHandler(id) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterEventHandler', true, String(id));
      eventHandlers.delete(id);
    },
    getViewProp(viewTag, propName) {
      recordCall('reanimated', 'ReanimatedProxy', 'getViewProp', false, String(viewTag) + '.' + String(propName));
      return Promise.reject(new Error('OpenPeach JSI Host: ReanimatedProxy.getViewProp not implemented'));
    },
    registerSensor(sensorType, interval, iosRef, handler) {
      const id = nextId++;
      recordCall('reanimated', 'ReanimatedProxy', 'registerSensor', true, String(sensorType));
      sensors.set(id, { sensorType, interval, iosRef, handler });
      return id;
    },
    unregisterSensor(id) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterSensor', true, String(id));
      sensors.delete(id);
    },
    getStaticFeatureFlag(name) {
      recordCall('reanimated', 'ReanimatedProxy', 'getStaticFeatureFlag', true, String(name));
      return featureFlags.get(name) ?? false;
    },
    setDynamicFeatureFlag(name, value) {
      recordCall('reanimated', 'ReanimatedProxy', 'setDynamicFeatureFlag', true, String(name) + '=' + Boolean(value));
      featureFlags.set(name, Boolean(value));
    },
    subscribeForKeyboardEvents(handler) {
      const id = nextId++;
      recordCall('reanimated', 'ReanimatedProxy', 'subscribeForKeyboardEvents', true, String(id));
      keyboardListeners.set(id, handler);
      return id;
    },
    unsubscribeFromKeyboardEvents(id) {
      recordCall('reanimated', 'ReanimatedProxy', 'unsubscribeFromKeyboardEvents', true, String(id));
      keyboardListeners.delete(id);
    },
    setViewStyle(tag, style) {
      recordCall('reanimated', 'ReanimatedProxy', 'setViewStyle', true, String(tag));
      viewStyles.set(tag, style);
    },
    configureLayoutAnimationBatch(batch) {
      recordCall('reanimated', 'ReanimatedProxy', 'configureLayoutAnimationBatch', true, '');
      layoutAnimationBatches.push(batch);
    },
    setShouldAnimateExitingForTag(tag, shouldAnimate) {
      recordCall('reanimated', 'ReanimatedProxy', 'setShouldAnimateExitingForTag', true, String(tag) + '=' + Boolean(shouldAnimate));
      exitingTags.set(tag, Boolean(shouldAnimate));
    },
    setCSSEventHandler(handler) {
      recordCall('reanimated', 'ReanimatedProxy', 'setCSSEventHandler', true, typeof handler);
      cssEventHandler = handler;
    },
    markNodeAsRemovable(shadowNodeWrapper) {
      recordCall('reanimated', 'ReanimatedProxy', 'markNodeAsRemovable', true, '');
      removableNodes.add(shadowNodeWrapper);
    },
    unmarkNodeAsRemovable(tag) {
      recordCall('reanimated', 'ReanimatedProxy', 'unmarkNodeAsRemovable', true, String(tag));
      removableNodes.delete(tag);
    },
    registerCSSKeyframes() { unimplemented('registerCSSKeyframes'); },
    unregisterCSSKeyframes() { unimplemented('unregisterCSSKeyframes'); },
    applyCSSAnimations() { unimplemented('applyCSSAnimations'); },
    unregisterCSSAnimations() { unimplemented('unregisterCSSAnimations'); },
    runCSSTransition() { unimplemented('runCSSTransition'); },
    unregisterCSSTransition() { unimplemented('unregisterCSSTransition'); },
    getSettledUpdates() { unimplemented('getSettledUpdates'); },
    registerPseudoStyles() { unimplemented('registerPseudoStyles'); },
    unregisterPseudoStyles() { unimplemented('unregisterPseudoStyles'); },
  };

  g._REANIMATED_VERSION_CPP = '4.7.1';
})
