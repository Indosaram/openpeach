#include "native_module_registry.h"
#include "fabric_ui_manager.h"

#include <cstdlib>
#include <iostream>
#include <sstream>

namespace openpeach {

NativeModuleRegistry::NativeModuleRegistry(HostState& state) : state_(state) {
  registerCoreModules();
  registerThirdPartyModules();
}

void NativeModuleRegistry::registerCoreModules() {
  // 1. PlatformConstants (react-native@0.86.3)
  auto platformConstants = std::make_shared<LoggedModuleHostObject>(state_, "PlatformConstants");
  platformConstants->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "isTesting", false);
    c.setProperty(rt, "isDisableAnimations", false);
    jsi::Object rnVer(rt);
    rnVer.setProperty(rt, "major", 0);
    rnVer.setProperty(rt, "minor", 86);
    rnVer.setProperty(rt, "patch", 3);
    rnVer.setProperty(rt, "prerelease", jsi::Value::null());
    c.setProperty(rt, "reactNativeVersion", std::move(rnVer));
    const std::string& osVer = state_.config.osVersion;
    const std::string& brand = state_.config.brand;
    const std::string& manufacturer = state_.config.manufacturer;
    const std::string& model = state_.config.modelName;
    if (state_.config.platform == "ios") {
      c.setProperty(rt, "forceTouchAvailable", false);
      c.setProperty(rt, "osVersion", jsi::String::createFromUtf8(rt, osVer));
      c.setProperty(rt, "systemName", jsi::String::createFromUtf8(rt, "iOS"));
      c.setProperty(rt, "interfaceIdiom",
          jsi::String::createFromUtf8(rt, state_.config.formFactor == "tablet" ? "pad" : "phone"));
    } else {
      int apiLevel = 35;
      if (!osVer.empty()) {
        int major = std::atoi(osVer.c_str());
        if (major >= 10) apiLevel = major + 20;
      }
      c.setProperty(rt, "Version", apiLevel);
      c.setProperty(rt, "Release", jsi::String::createFromUtf8(rt, osVer));
      c.setProperty(rt, "Serial", jsi::String::createFromUtf8(rt, "unknown"));
      c.setProperty(rt, "Fingerprint", jsi::String::createFromUtf8(rt, brand + "/" + model + "/" + osVer));
      c.setProperty(rt, "Model", jsi::String::createFromUtf8(rt, model));
      c.setProperty(rt, "Brand", jsi::String::createFromUtf8(rt, brand));
      c.setProperty(rt, "Manufacturer", jsi::String::createFromUtf8(rt, manufacturer));
      c.setProperty(rt, "ServerHost", jsi::String::createFromUtf8(rt, "localhost:8081"));
      c.setProperty(rt, "uiMode", jsi::String::createFromUtf8(rt, "normal"));
    }
    return jsi::Value(rt, c);
  });
  registerModule("PlatformConstants", platformConstants);

  // 2. DeviceInfo (react-native@0.86.3)
  auto deviceInfo = std::make_shared<LoggedModuleHostObject>(state_, "DeviceInfo");
  deviceInfo->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    jsi::Object dims(rt);
    double physW = state_.config.physicalWidth > 0 ? state_.config.physicalWidth : state_.config.width * state_.config.scale;
    double physH = state_.config.physicalHeight > 0 ? state_.config.physicalHeight : state_.config.height * state_.config.scale;
    auto makeLogicalDim = [&](jsi::Runtime& rt) {
      jsi::Object d(rt);
      d.setProperty(rt, "width", state_.config.width);
      d.setProperty(rt, "height", state_.config.height);
      d.setProperty(rt, "scale", state_.config.scale);
      d.setProperty(rt, "fontScale", 1.0);
      return d;
    };
    auto makePhysicalDim = [&](jsi::Runtime& rt) {
      jsi::Object d(rt);
      d.setProperty(rt, "width", physW);
      d.setProperty(rt, "height", physH);
      d.setProperty(rt, "scale", state_.config.scale);
      d.setProperty(rt, "fontScale", 1.0);
      d.setProperty(rt, "densityDpi", state_.config.scale * 160.0);
      return d;
    };
    dims.setProperty(rt, "window", makeLogicalDim(rt));
    dims.setProperty(rt, "screen", makeLogicalDim(rt));
    dims.setProperty(rt, "windowPhysicalPixels", makePhysicalDim(rt));
    dims.setProperty(rt, "screenPhysicalPixels", makePhysicalDim(rt));
    c.setProperty(rt, "Dimensions", std::move(dims));
    c.setProperty(rt, "isIPhoneX_deprecated", false);
    return jsi::Value(rt, c);
  });
  registerModule("DeviceInfo", deviceInfo);

  // 3. SourceCode (react-native@0.86.3)
  auto sourceCode = std::make_shared<LoggedModuleHostObject>(state_, "SourceCode");
  sourceCode->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "scriptURL", jsi::String::createFromUtf8(rt, "file://" + state_.config.bundlePath));
    return jsi::Value(rt, c);
  });
  registerModule("SourceCode", sourceCode);

  // 4. ExceptionsManager (react-native@0.86.3)
  auto excMgr = std::make_shared<LoggedModuleHostObject>(state_, "ExceptionsManager");
  auto recordExc = [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
    std::ostringstream oss;
    for (size_t i = 0; i < count; ++i) {
      if (i > 0) oss << " | ";
      oss << jsValueSummary(rt, args[i]);
    }
    std::string summary = oss.str();
    if (summary.find("\"isFatal\":true") != std::string::npos) {
      state_.recordFatalException();
    }
    state_.exceptions.push_back(summary);
    std::cerr << "[ExceptionsManager] " << summary << "\n";
    return jsi::Value::undefined();
  };
  excMgr->addMethod("reportFatalException", [this, recordExc](jsi::Runtime& rt, const jsi::Value& self, const jsi::Value* args, size_t count) {
    state_.recordFatalException();
    return recordExc(rt, self, args, count);
  });
  excMgr->addMethod("reportSoftException", recordExc);
  excMgr->addMethod("reportException", recordExc);
  excMgr->addMethod("updateExceptionMessage", recordExc);
  // react-native@0.86.3 ExceptionsManagerModule.java: dismissRedbox() is a no-op when DevSupportManager is disabled.
  excMgr->addMethod("dismissRedbox", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("ExceptionsManager", "dismissRedbox",
        "react-native@0.86.3 ExceptionsManagerModule.java: no RedBox when dev support is disabled");
    return jsi::Value::undefined();
  });
  registerModule("ExceptionsManager", excMgr);

  // 5. Timing (react-native@0.86.3)
  auto timing = std::make_shared<LoggedModuleHostObject>(state_, "Timing");
  timing->addMethod("createTimer", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
    if (count >= 4 && args[0].isNumber() && args[1].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      double duration = args[1].getNumber();
      bool repeats = count >= 4 && args[3].isBool() ? args[3].getBool() : false;
      TimerEntry entry;
      entry.id = id;
      entry.delayMs = duration;
      entry.dueMs = state_.nowMs() + duration;
      entry.interval = repeats;
      entry.rnTimingModule = true;
      state_.timers.push_back(std::move(entry));
    }
    return jsi::Value::undefined();
  });
  timing->addMethod("deleteTimer", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      for (auto& t : state_.timers) {
        if (t.id == id && t.rnTimingModule) t.cancelled = true;
      }
    }
    return jsi::Value::undefined();
  });
  timing->addMethod("setSendIdleEvents", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) {
      state_.sendIdleEvents = args[0].getBool();
    }
    return jsi::Value::undefined();
  });
  registerModule("Timing", timing);

  // 6. UIManager (legacy Paper bridge, react-native@0.86.3)
  auto uiMgr = std::make_shared<LoggedModuleHostObject>(state_, "UIManager");
  uiMgr->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.logUi("UIManager", "getConstants", "");
    jsi::Object c(rt);
    c.setProperty(rt, "RCTView", makeViewManagerConfig(rt, "RCTView"));
    c.setProperty(rt, "RCTText", makeViewManagerConfig(rt, "RCTText"));
    c.setProperty(rt, "RCTRawText", makeViewManagerConfig(rt, "RCTRawText"));
    c.setProperty(rt, "RCTVirtualText", makeViewManagerConfig(rt, "RCTVirtualText"));
    c.setProperty(rt, "RCTImageView", makeViewManagerConfig(rt, "RCTImageView"));
    c.setProperty(rt, "RCTScrollView", makeViewManagerConfig(rt, "RCTScrollView"));
    c.setProperty(rt, "AndroidTextInput", makeViewManagerConfig(rt, "AndroidTextInput"));
    return jsi::Value(rt, c);
  });
  uiMgr->addMethod("getConstantsForViewManager", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = count > 0 && args[0].isString() ? args[0].getString(rt).utf8(rt) : "";
    state_.logUi("UIManager", "getConstantsForViewManager", "\"" + name + "\"");
    return jsi::Value(rt, makeViewManagerConfig(rt, name));
  });
  uiMgr->addMethod("getDefaultEventTypes", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.logUi("UIManager", "getDefaultEventTypes", "");
    jsi::Object ev(rt);
    ev.setProperty(rt, "bubblingEventTypes", jsi::Object(rt));
    ev.setProperty(rt, "directEventTypes", jsi::Object(rt));
    return jsi::Value(rt, ev);
  });
  const char* uiMutators[] = {
      "createView", "updateView", "manageChildren", "setChildren",
      "replaceExistingNonRootView", "removeRootView", "dispatchViewManagerCommand",
      "measure", "measureInWindow", "measureLayout", "setJSResponder",
      "clearJSResponder", "configureNextLayoutAnimation", "sendAccessibilityEvent"
  };
  for (const char* m : uiMutators) {
    std::string methodName(m);
    uiMgr->addMethod(methodName, [this, methodName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::ostringstream oss;
      for (size_t i = 0; i < count; ++i) {
        if (i > 0) oss << ", ";
        oss << jsValueSummary(rt, args[i]);
      }
      state_.logUi("UIManager", methodName, oss.str());
      return jsi::Value::undefined();
    });
  }
  registerModule("UIManager", uiMgr);

  // 7. AppState (react-native@0.86.3)
  auto appState = std::make_shared<LoggedModuleHostObject>(state_, "AppState");
  appState->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "initialAppState", jsi::String::createFromUtf8(rt, "active"));
    return jsi::Value(rt, c);
  });
  appState->addMethod("getCurrentAppState", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
      jsi::Object res(rt);
      res.setProperty(rt, "app_state", jsi::String::createFromUtf8(rt, "active"));
      args[0].getObject(rt).asFunction(rt).call(rt, res);
    }
    return jsi::Value::undefined();
  });
  appState->addEventEmitterMethods();
  registerModule("AppState", appState);

  // 8. Appearance (react-native@0.86.3)
  auto appearance = std::make_shared<LoggedModuleHostObject>(state_, "Appearance");
  appearance->addMethod("getColorScheme", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.colorScheme));
  });
  appearance->addMethod("setColorScheme", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      state_.colorScheme = args[0].asString(rt).utf8(rt);
    }
    return jsi::Value::undefined();
  });
  appearance->addEventEmitterMethods();
  registerModule("Appearance", appearance);

  // 9. I18nManager (react-native@0.86.3)
  auto i18n = std::make_shared<LoggedModuleHostObject>(state_, "I18nManager");
  i18n->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "isRTL", state_.forceRTL);
    c.setProperty(rt, "doLeftAndRightSwapInRTL", state_.swapLeftAndRightInRTL);
    c.setProperty(rt, "localeIdentifier", jsi::String::createFromUtf8(rt, "en_US"));
    return jsi::Value(rt, c);
  });
  i18n->addMethod("allowRTL", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.allowRTL = args[0].getBool();
    return jsi::Value::undefined();
  });
  i18n->addMethod("forceRTL", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.forceRTL = args[0].getBool();
    return jsi::Value::undefined();
  });
  i18n->addMethod("swapLeftAndRightInRTL", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.swapLeftAndRightInRTL = args[0].getBool();
    return jsi::Value::undefined();
  });
  registerModule("I18nManager", i18n);

  // 10. StatusBarManager (react-native@0.86.3 — partial: stores real state; animated transitions unimplemented)
  auto statusBar = std::make_shared<LoggedModuleHostObject>(state_, "StatusBarManager", true);
  statusBar->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "HEIGHT", state_.config.statusBarHeight);
    c.setProperty(rt, "DEFAULT_BACKGROUND_COLOR", state_.statusBarColor);
    return jsi::Value(rt, c);
  });
  statusBar->addMethod("setStyle", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) state_.statusBarStyle = args[0].asString(rt).utf8(rt);
    return jsi::Value::undefined();
  });
  statusBar->addMethod("setHidden", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.statusBarHidden = args[0].getBool();
    return jsi::Value::undefined();
  });
  statusBar->addMethod("setColor", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) state_.statusBarColor = static_cast<int>(args[0].getNumber());
    return jsi::Value::undefined();
  });
  statusBar->addMethod("setTranslucent", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.statusBarTranslucent = args[0].getBool();
    return jsi::Value::undefined();
  });
  registerModule("StatusBarManager", statusBar);

  // 11. DeviceEventManager (react-native@0.86.3 — partial: hardware back press handler is unimplemented in headless host)
  auto deviceEvents = std::make_shared<LoggedModuleHostObject>(state_, "DeviceEventManager", true);
  registerModule("DeviceEventManager", deviceEvents);

  // 12. NativeDOMCxx (core RN 0.86.3 Fabric DOM C++ TurboModule — partial)
  auto nativeDom = std::make_shared<LoggedModuleHostObject>(state_, "NativeDOMCxx", true);
  nativeDom->addMethod("linkRootNode", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int rootTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    int handle = state_.nextShadowNodeHandle++;
    state_.activeShadowNodes.insert(handle);
    if (count >= 2) {
      state_.linkedRootNodes[rootTag] = std::make_shared<jsi::Value>(rt, args[1]);
    }
    state_.logUi("Fabric", "NativeDOMCxx.linkRootNode", "rootTag=" + std::to_string(rootTag));
    return jsi::Object::createFromHostObject(
        rt, std::make_shared<ShadowNodeHostObject>(handle, rootTag, "RootShadowNode", rootTag));
  });
  nativeDom->addMethod("isConnected", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      return jsi::Value(state_.activeShadowNodes.count(node->handle) > 0);
    }
    return jsi::Value(false);
  });
  nativeDom->addMethod("getTagName", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, node->viewName));
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "RCTView"));
  });
  nativeDom->addMethod("getBoundingClientRect", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Array rect(rt, 4);
    rect.setValueAtIndex(rt, 0, 0.0);
    rect.setValueAtIndex(rt, 1, 0.0);
    rect.setValueAtIndex(rt, 2, state_.config.width);
    rect.setValueAtIndex(rt, 3, state_.config.height);
    return jsi::Value(rt, rect);
  });
  registerModule("NativeDOMCxx", nativeDom);

  // 13. ImageLoader (react-native@0.86.3 — partial: getConstants/queryCache implemented; network fetch unimplemented)
  auto imageLoader = std::make_shared<LoggedModuleHostObject>(state_, "ImageLoader", true);
  imageLoader->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  imageLoader->addMethod("queryCache", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Object(rt));
  });
  registerModule("ImageLoader", imageLoader);

  // 14. Networking (react-native@0.86.3 — partial: event emitter registration only; live HTTP sendRequest unimplemented)
  auto networking = std::make_shared<LoggedModuleHostObject>(state_, "Networking", true);
  networking->addEventEmitterMethods();
  registerModule("Networking", networking);

  // 15. WebSocketModule (react-native@0.86.3 — partial: event emitter registration only; live sockets unimplemented)
  auto wsMod = std::make_shared<LoggedModuleHostObject>(state_, "WebSocketModule", true);
  wsMod->addEventEmitterMethods();
  registerModule("WebSocketModule", wsMod);
}

} // namespace openpeach
