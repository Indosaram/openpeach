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
  const cssKeyframes = new Map();
  const cssAnimations = new Map();
  const cssTransitions = new Map();
  const pseudoStyles = new Map();
  const settledUpdates = [];
  let cssEventHandler = null;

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
    getViewProp(viewTag, propName, callback) {
      recordCall('reanimated', 'ReanimatedProxy', 'getViewProp', true, String(viewTag) + '.' + String(propName));
      const st = viewStyles.get(viewTag);
      const val = (st && typeof st === 'object' && propName in st) ? st[propName] : null;
      if (typeof callback === 'function') {
        callback(val);
        return undefined;
      }
      return Promise.resolve(val);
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
    registerCSSKeyframes(animationName, viewName, keyframesConfig) {
      recordCall('reanimated', 'ReanimatedProxy', 'registerCSSKeyframes', true, String(animationName));
      cssKeyframes.set(String(animationName), { viewName, keyframesConfig });
    },
    unregisterCSSKeyframes(animationName, viewName) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterCSSKeyframes', true, String(animationName));
      cssKeyframes.delete(String(animationName));
    },
    applyCSSAnimations(shadowNodeWrapper, animationUpdates) {
      recordCall('reanimated', 'ReanimatedProxy', 'applyCSSAnimations', true, '');
      cssAnimations.set(shadowNodeWrapper, animationUpdates);
    },
    unregisterCSSAnimations(viewTag) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterCSSAnimations', true, String(viewTag));
      cssAnimations.delete(viewTag);
    },
    runCSSTransition(shadowNodeWrapper, transitionConfig) {
      recordCall('reanimated', 'ReanimatedProxy', 'runCSSTransition', true, '');
      cssTransitions.set(shadowNodeWrapper, transitionConfig);
    },
    unregisterCSSTransition(viewTag) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterCSSTransition', true, String(viewTag));
      cssTransitions.delete(viewTag);
    },
    getSettledUpdates() {
      recordCall('reanimated', 'ReanimatedProxy', 'getSettledUpdates', true, '');
      return settledUpdates.splice(0, settledUpdates.length);
    },
    registerPseudoStyles(shadowNodeWrapper, styles) {
      recordCall('reanimated', 'ReanimatedProxy', 'registerPseudoStyles', true, '');
      pseudoStyles.set(shadowNodeWrapper, styles);
    },
    unregisterPseudoStyles(viewTag) {
      recordCall('reanimated', 'ReanimatedProxy', 'unregisterPseudoStyles', true, String(viewTag));
      pseudoStyles.delete(viewTag);
    },
  };

  g._REANIMATED_VERSION_CPP = '4.7.1';
})
