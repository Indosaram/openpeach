#include "native_module_registry.h"
#include "fabric_ui_manager.h"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <sstream>

namespace openpeach {

NativeModuleRegistry::NativeModuleRegistry(HostState& state) : state_(state) {
  registerCoreModules();
  registerNetworkModules();
  registerStorageCryptoModules();
  registerDeviceUiModules();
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
      if (!osVer.empty()) {
        static const std::unordered_map<int, int> kAndroidApiLevel = {
            {10, 29}, {11, 30}, {12, 31}, {13, 33}, {14, 34}, {15, 35}, {16, 36},
        };
        int major = std::atoi(osVer.c_str());
        auto it = kAndroidApiLevel.find(major);
        if (it != kAndroidApiLevel.end()) {
          c.setProperty(rt, "Version", it->second);
        }
        c.setProperty(rt, "Release", jsi::String::createFromUtf8(rt, osVer));
      } else {
        state_.logModule("method", "PlatformConstants", "Version", false, "unavailable: --os-version not provided");
      }
      if (!state_.config.serial.empty()) {
        c.setProperty(rt, "Serial", jsi::String::createFromUtf8(rt, state_.config.serial));
      } else {
        state_.logModule("method", "PlatformConstants", "Serial", false, "unavailable: --serial not provided");
      }
      if (!state_.config.fingerprint.empty()) {
        c.setProperty(rt, "Fingerprint", jsi::String::createFromUtf8(rt, state_.config.fingerprint));
      } else {
        state_.logModule("method", "PlatformConstants", "Fingerprint", false, "unavailable: --fingerprint not provided");
      }
      c.setProperty(rt, "Model", jsi::String::createFromUtf8(rt, model));
      c.setProperty(rt, "Brand", jsi::String::createFromUtf8(rt, brand));
      c.setProperty(rt, "Manufacturer", jsi::String::createFromUtf8(rt, manufacturer));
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
      d.setProperty(rt, "fontScale", state_.config.fontScale);
      return d;
    };
    auto makePhysicalDim = [&](jsi::Runtime& rt) {
      jsi::Object d(rt);
      d.setProperty(rt, "width", physW);
      d.setProperty(rt, "height", physH);
      d.setProperty(rt, "scale", state_.config.scale);
      d.setProperty(rt, "fontScale", state_.config.fontScale);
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
    std::string bp = state_.config.bundlePath;
    std::replace(bp.begin(), bp.end(), '\\', '/');
    std::string scriptUrl = (!bp.empty() && bp[0] != '/') ? ("file:///" + bp) : ("file://" + bp);
    c.setProperty(rt, "scriptURL", jsi::String::createFromUtf8(rt, scriptUrl));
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
    return jsi::Value(rt, makeDefaultEventTypes(rt));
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
    if (!state_.config.locale.empty()) {
      std::string locId = state_.config.locale;
      std::replace(locId.begin(), locId.end(), '-', '_');
      c.setProperty(rt, "localeIdentifier", jsi::String::createFromUtf8(rt, locId));
    } else {
      state_.logModule("method", "I18nManager", "localeIdentifier", false, "unavailable: --locale not provided");
      c.setProperty(rt, "localeIdentifier", jsi::Value::undefined());
    }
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

  // 10. StatusBarManager (react-native@0.86.3 — all 5 Android spec methods implemented)
  auto statusBar = std::make_shared<LoggedModuleHostObject>(state_, "StatusBarManager", ModuleStatus::Implemented);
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

  // 11. DeviceEventManager (react-native@0.86.3 — invokeDefaultBackPressHandler)
  auto deviceEvents = std::make_shared<LoggedModuleHostObject>(state_, "DeviceEventManager", ModuleStatus::Implemented);
  deviceEvents->addMethod("invokeDefaultBackPressHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.backPressInvoked = true;
    return jsi::Value::undefined();
  });
  registerModule("DeviceEventManager", deviceEvents);

  // 12. NativeDOMCxx (core RN 0.86.3 Fabric DOM C++ TurboModule)
  auto pointerCaptures = std::make_shared<std::unordered_map<int, std::unordered_set<int>>>();
  auto nativeDom = std::make_shared<LoggedModuleHostObject>(state_, "NativeDOMCxx", ModuleStatus::Implemented);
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
  nativeDom->addMethod("measure", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(
          rt, 0.0, 0.0, state_.config.width, state_.config.height, 0.0, 0.0);
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("measureInWindow", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(
          rt, 0.0, 0.0, state_.config.width, state_.config.height);
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("measureLayout", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 4 && args[3].isObject() && args[3].getObject(rt).isFunction(rt)) {
      args[3].getObject(rt).asFunction(rt).call(
          rt, 0.0, 0.0, state_.config.width, state_.config.height);
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("getParentNode", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      auto target = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      std::function<std::shared_ptr<ShadowNodeHostObject>(const std::shared_ptr<ShadowNodeHostObject>&)> findParent =
          [&](const std::shared_ptr<ShadowNodeHostObject>& cur) -> std::shared_ptr<ShadowNodeHostObject> {
        if (!cur) return nullptr;
        for (const auto& ch : cur->children) {
          if (ch && ch->handle == target->handle) return cur;
          auto found = findParent(ch);
          if (found) return found;
        }
        return nullptr;
      };
      for (const auto& kv : state_.committedRoots) {
        for (const auto& root : kv.second) {
          auto p = findParent(root);
          if (p) return jsi::Value(rt, jsi::Object::createFromHostObject(rt, p));
        }
      }
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("getChildNodes", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      jsi::Array arr(rt, node->children.size());
      for (size_t i = 0; i < node->children.size(); ++i) {
        arr.setValueAtIndex(rt, i, jsi::Object::createFromHostObject(rt, node->children[i]));
      }
      return jsi::Value(rt, arr);
    }
    return jsi::Value(rt, jsi::Array(rt, 0));
  });
  nativeDom->addMethod("getTextContent", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string out;
    std::function<void(const std::shared_ptr<ShadowNodeHostObject>&)> collect = [&](const std::shared_ptr<ShadowNodeHostObject>& n) {
      if (!n) return;
      if (n->viewName == "RCTRawText") {
        auto pos = n->propsJson.find("\"text\":\"");
        if (pos != std::string::npos) {
          size_t start = pos + 8;
          size_t end = n->propsJson.find('"', start);
          if (end != std::string::npos) out += n->propsJson.substr(start, end - start);
        }
      }
      for (const auto& ch : n->children) collect(ch);
    };
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      collect(args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt));
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, out));
  });
  nativeDom->addMethod("compareDocumentPosition", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 2 || !args[0].isObject() || !args[1].isObject() ||
        !args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt) ||
        !args[1].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
      return jsi::Value(1);  // DOCUMENT_POSITION_DISCONNECTED
    }
    auto a = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
    auto b = args[1].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
    if (a->handle == b->handle) return jsi::Value(0);
    std::function<bool(const std::shared_ptr<ShadowNodeHostObject>&, int)> contains =
        [&](const std::shared_ptr<ShadowNodeHostObject>& cur, int targetHandle) -> bool {
      if (!cur) return false;
      for (const auto& ch : cur->children) {
        if (ch && (ch->handle == targetHandle || contains(ch, targetHandle))) return true;
      }
      return false;
    };
    if (contains(a, b->handle)) return jsi::Value(4 | 16);  // FOLLOWING | CONTAINED_BY
    if (contains(b, a->handle)) return jsi::Value(2 | 8);   // PRECEDING | CONTAINS
    std::vector<int> order;
    std::function<void(const std::shared_ptr<ShadowNodeHostObject>&)> walk =
        [&](const std::shared_ptr<ShadowNodeHostObject>& cur) {
      if (!cur) return;
      order.push_back(cur->handle);
      for (const auto& ch : cur->children) walk(ch);
    };
    for (const auto& kv : state_.committedRoots) {
      for (const auto& r : kv.second) walk(r);
    }
    auto ia = std::find(order.begin(), order.end(), a->handle);
    auto ib = std::find(order.begin(), order.end(), b->handle);
    if (ia == order.end() || ib == order.end()) return jsi::Value(1);
    return jsi::Value(ia < ib ? 4 : 2);
  });
  nativeDom->addMethod("setPointerCapture", [pointerCaptures](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt) && args[1].isNumber()) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      (*pointerCaptures)[node->handle].insert(static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("releasePointerCapture", [pointerCaptures](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt) && args[1].isNumber()) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      (*pointerCaptures)[node->handle].erase(static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeDom->addMethod("hasPointerCapture", [pointerCaptures](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt) && args[1].isNumber()) {
      auto node = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt);
      auto it = pointerCaptures->find(node->handle);
      return jsi::Value(it != pointerCaptures->end() && it->second.count(static_cast<int>(args[1].getNumber())) > 0);
    }
    return jsi::Value(false);
  });
  registerModule("NativeDOMCxx", nativeDom);

  // (ImageLoader, Networking, WebSocketModule are registered in registerNetworkModules())

  // 16. IntentAndroid & LinkingManager (react-native@0.86.3 — Linking TurboModules; openSettings/sendIntent unavailable on macOS -> Partial)
  auto openedUrls = std::make_shared<std::vector<std::string>>();
  auto makeLinkingModule = [this, openedUrls](const std::string& modName) {
    auto mod = std::make_shared<LoggedModuleHostObject>(state_, modName, ModuleStatus::Partial);
    mod->addMethod("getInitialURL", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::null());
    });
    mod->addMethod("canOpenURL", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      bool ok = url.rfind("http://", 0) == 0 || url.rfind("https://", 0) == 0;
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(ok));
    });
    mod->addMethod("openURL", [this, openedUrls, modName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      openedUrls->push_back(url);
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      if (!state_.systemBoundary) {
        state_.recordNoop(modName, "openURL", "MacSystemBoundary not initialized");
        return promise.getPropertyAsFunction(rt, "reject").callWithThis(
            rt, promise, jsi::String::createFromUtf8(rt, "System boundary not initialized"));
      }
      if (!url.empty()) {
        auto res = state_.systemBoundary->openBrowser(url);
        if (!res.error.empty()) {
          return promise.getPropertyAsFunction(rt, "reject").callWithThis(
              rt, promise, jsi::String::createFromUtf8(rt, res.error));
        }
      }
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
    });
    mod->addMethod("openSettings", [this, modName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      state_.recordNoop(modName, "openSettings", "Android/iOS app settings screen has no macOS host equivalent");
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, modName + ".openSettings unavailable on macOS host"));
    });
    mod->addMethod("sendIntent", [this, modName](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      state_.recordNoop(modName, "sendIntent", "Android Intent dispatch has no macOS host equivalent");
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "reject").callWithThis(
          rt, promise, jsi::String::createFromUtf8(rt, modName + ".sendIntent unavailable on macOS host"));
    });
    mod->addEventEmitterMethods();
    return mod;
  };
  registerModule("IntentAndroid", makeLinkingModule("IntentAndroid"));
  registerModule("LinkingManager", makeLinkingModule("LinkingManager"));

  // 17. NativeAnimatedModule (react-native@0.86.3 — real in-memory animated node graph + batched opcode decoder)
  struct AnimNode {
    double value = 0.0;
    double offset = 0.0;
    std::string type;
    std::vector<int> children;
    std::vector<int> views;
  };
  auto animNodes = std::make_shared<std::unordered_map<int, AnimNode>>();
  auto animListening = std::make_shared<std::unordered_set<int>>();
  auto animActiveIds = std::make_shared<std::unordered_map<int, int>>();
  auto animEvents = std::make_shared<std::unordered_map<std::string, int>>();
  auto animBatchDepth = std::make_shared<int>(0);
  auto nativeAnim = std::make_shared<LoggedModuleHostObject>(state_, "NativeAnimatedModule", ModuleStatus::Implemented);

  auto opCreateAnimatedNode = [animNodes](jsi::Runtime& rt, int tag, const jsi::Value& cfgVal) {
    if (!cfgVal.isObject()) return;
    jsi::Object cfg = cfgVal.getObject(rt);
    AnimNode n;
    if (cfg.hasProperty(rt, "type") && cfg.getProperty(rt, "type").isString()) {
      n.type = cfg.getProperty(rt, "type").asString(rt).utf8(rt);
    }
    if (cfg.hasProperty(rt, "value") && cfg.getProperty(rt, "value").isNumber()) {
      n.value = cfg.getProperty(rt, "value").getNumber();
    }
    if (cfg.hasProperty(rt, "offset") && cfg.getProperty(rt, "offset").isNumber()) {
      n.offset = cfg.getProperty(rt, "offset").getNumber();
    }
    (*animNodes)[tag] = std::move(n);
  };
  auto opUpdateAnimatedNodeConfig = [animNodes](jsi::Runtime& rt, int tag, const jsi::Value& cfgVal) {
    if (!cfgVal.isObject()) return;
    jsi::Object cfg = cfgVal.getObject(rt);
    auto& n = (*animNodes)[tag];
    if (cfg.hasProperty(rt, "value") && cfg.getProperty(rt, "value").isNumber()) {
      n.value = cfg.getProperty(rt, "value").getNumber();
    }
    if (cfg.hasProperty(rt, "offset") && cfg.getProperty(rt, "offset").isNumber()) {
      n.offset = cfg.getProperty(rt, "offset").getNumber();
    }
  };
  auto opGetValue = [animNodes](jsi::Runtime& rt, int tag, const jsi::Value& cbVal) {
    if (cbVal.isObject() && cbVal.getObject(rt).isFunction(rt)) {
      auto it = animNodes->find(tag);
      double v = (it != animNodes->end()) ? (it->second.value + it->second.offset) : 0.0;
      cbVal.getObject(rt).asFunction(rt).call(rt, jsi::Value(v));
    }
  };
  auto opStartListening = [animListening](int tag) { animListening->insert(tag); };
  auto opStopListening = [animListening](int tag) { animListening->erase(tag); };
  auto opConnectNodes = [animNodes](int parentTag, int childTag) {
    (*animNodes)[parentTag].children.push_back(childTag);
  };
  auto opDisconnectNodes = [animNodes](int parentTag, int childTag) {
    auto it = animNodes->find(parentTag);
    if (it != animNodes->end()) {
      auto& c = it->second.children;
      c.erase(std::remove(c.begin(), c.end(), childTag), c.end());
    }
  };
  auto opStartAnimating = [animNodes, animActiveIds](
      jsi::Runtime& rt, int animId, int nodeTag, const jsi::Value& cfgVal, const jsi::Value* cbVal) {
    (*animActiveIds)[animId] = nodeTag;
    if (cfgVal.isObject()) {
      jsi::Object cfg = cfgVal.getObject(rt);
      if (cfg.hasProperty(rt, "toValue") && cfg.getProperty(rt, "toValue").isNumber()) {
        (*animNodes)[nodeTag].value = cfg.getProperty(rt, "toValue").getNumber();
      }
    }
    animActiveIds->erase(animId);
    if (cbVal && cbVal->isObject() && cbVal->getObject(rt).isFunction(rt)) {
      jsi::Object res(rt);
      res.setProperty(rt, "finished", true);
      cbVal->getObject(rt).asFunction(rt).call(rt, std::move(res));
    }
  };
  auto opStopAnimation = [animActiveIds](int animId) { animActiveIds->erase(animId); };
  auto opSetValue = [animNodes](int tag, double v) { (*animNodes)[tag].value = v; };
  auto opSetOffset = [animNodes](int tag, double v) { (*animNodes)[tag].offset = v; };
  auto opFlattenOffset = [animNodes](int tag) {
    auto& n = (*animNodes)[tag];
    n.value += n.offset;
    n.offset = 0.0;
  };
  auto opExtractOffset = [animNodes](int tag) {
    auto& n = (*animNodes)[tag];
    n.offset += n.value;
    n.value = 0.0;
  };
  auto opConnectToView = [animNodes](int nodeTag, int viewTag) {
    (*animNodes)[nodeTag].views.push_back(viewTag);
  };
  auto opDisconnectFromView = [animNodes](int nodeTag, int viewTag) {
    auto it = animNodes->find(nodeTag);
    if (it != animNodes->end()) {
      auto& v = it->second.views;
      v.erase(std::remove(v.begin(), v.end(), viewTag), v.end());
    }
  };
  auto opRestoreDefaultValues = [animNodes](int tag) { animNodes->erase(tag); };
  auto opDropNode = [animNodes](int tag) { animNodes->erase(tag); };
  auto opAddEvent = [animEvents](jsi::Runtime& rt, int viewTag, const std::string& eventName, const jsi::Value& mapVal) {
    if (!mapVal.isObject()) return;
    std::string key = std::to_string(viewTag) + ":" + eventName;
    auto mapping = mapVal.getObject(rt);
    int nodeTag = (mapping.hasProperty(rt, "animatedValueTag") && mapping.getProperty(rt, "animatedValueTag").isNumber())
        ? static_cast<int>(mapping.getProperty(rt, "animatedValueTag").getNumber()) : 0;
    (*animEvents)[key] = nodeTag;
  };
  auto opRemoveEvent = [animEvents](int viewTag, const std::string& eventName) {
    animEvents->erase(std::to_string(viewTag) + ":" + eventName);
  };

  nativeAnim->addMethod("startOperationBatch", [animBatchDepth](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    ++(*animBatchDepth);
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("finishOperationBatch", [animBatchDepth](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    if (*animBatchDepth > 0) --(*animBatchDepth);
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("createAnimatedNode", [opCreateAnimatedNode](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber()) opCreateAnimatedNode(rt, static_cast<int>(args[0].getNumber()), args[1]);
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("updateAnimatedNodeConfig", [opUpdateAnimatedNodeConfig](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber()) opUpdateAnimatedNodeConfig(rt, static_cast<int>(args[0].getNumber()), args[1]);
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("getValue", [opGetValue](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber()) opGetValue(rt, static_cast<int>(args[0].getNumber()), args[1]);
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("startListeningToAnimatedNodeValue", [opStartListening](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opStartListening(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("stopListeningToAnimatedNodeValue", [opStopListening](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opStopListening(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("connectAnimatedNodes", [opConnectNodes](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opConnectNodes(static_cast<int>(args[0].getNumber()), static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("disconnectAnimatedNodes", [opDisconnectNodes](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opDisconnectNodes(static_cast<int>(args[0].getNumber()), static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("startAnimatingNode", [opStartAnimating](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 3 && args[0].isNumber() && args[1].isNumber()) {
      opStartAnimating(rt, static_cast<int>(args[0].getNumber()), static_cast<int>(args[1].getNumber()),
                       args[2], count >= 4 ? &args[3] : nullptr);
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("stopAnimation", [opStopAnimation](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opStopAnimation(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("setAnimatedNodeValue", [opSetValue](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opSetValue(static_cast<int>(args[0].getNumber()), args[1].getNumber());
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("setAnimatedNodeOffset", [opSetOffset](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opSetOffset(static_cast<int>(args[0].getNumber()), args[1].getNumber());
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("flattenAnimatedNodeOffset", [opFlattenOffset](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opFlattenOffset(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("extractAnimatedNodeOffset", [opExtractOffset](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opExtractOffset(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("connectAnimatedNodeToView", [opConnectToView](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opConnectToView(static_cast<int>(args[0].getNumber()), static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("disconnectAnimatedNodeFromView", [opDisconnectFromView](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isNumber()) {
      opDisconnectFromView(static_cast<int>(args[0].getNumber()), static_cast<int>(args[1].getNumber()));
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("restoreDefaultValues", [opRestoreDefaultValues](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opRestoreDefaultValues(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("dropAnimatedNode", [opDropNode](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) opDropNode(static_cast<int>(args[0].getNumber()));
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("addAnimatedEventToView", [opAddEvent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 3 && args[0].isNumber() && args[1].isString()) {
      opAddEvent(rt, static_cast<int>(args[0].getNumber()), args[1].asString(rt).utf8(rt), args[2]);
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("removeAnimatedEventFromView", [opRemoveEvent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isNumber() && args[1].isString()) {
      opRemoveEvent(static_cast<int>(args[0].getNumber()), args[1].asString(rt).utf8(rt));
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addMethod("queueAndExecuteBatchedOperations",
      [opCreateAnimatedNode, opUpdateAnimatedNodeConfig, opGetValue, opStartListening, opStopListening,
       opConnectNodes, opDisconnectNodes, opStartAnimating, opStopAnimation, opSetValue, opSetOffset,
       opFlattenOffset, opExtractOffset, opConnectToView, opDisconnectFromView, opRestoreDefaultValues,
       opDropNode, opAddEvent, opRemoveEvent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isObject() || !args[0].asObject(rt).isArray(rt)) {
      return jsi::Value::undefined();
    }
    jsi::Array ops = args[0].asObject(rt).asArray(rt);
    size_t len = ops.size(rt);
    size_t i = 0;
    auto nextVal = [&]() -> jsi::Value {
      return (i < len) ? ops.getValueAtIndex(rt, i++) : jsi::Value::undefined();
    };
    auto nextInt = [&]() -> int {
      auto v = nextVal();
      return v.isNumber() ? static_cast<int>(v.getNumber()) : 0;
    };
    auto nextNum = [&]() -> double {
      auto v = nextVal();
      return v.isNumber() ? v.getNumber() : 0.0;
    };
    auto nextStr = [&]() -> std::string {
      auto v = nextVal();
      return v.isString() ? v.asString(rt).utf8(rt) : "";
    };
    // React Native NativeAnimatedModule.java BatchExecutionOpCodes (1..21)
    while (i < len) {
      int opcode = nextInt();
      switch (opcode) {
        case 1: {  // OP_CODE_CREATE_ANIMATED_NODE(tag, config)
          int tag = nextInt();
          auto cfg = nextVal();
          opCreateAnimatedNode(rt, tag, cfg);
          break;
        }
        case 2: {  // OP_CODE_UPDATE_ANIMATED_NODE_CONFIG(tag, config)
          int tag = nextInt();
          auto cfg = nextVal();
          opUpdateAnimatedNodeConfig(rt, tag, cfg);
          break;
        }
        case 3: {  // OP_CODE_GET_VALUE(tag, callback)
          int tag = nextInt();
          auto cb = nextVal();
          opGetValue(rt, tag, cb);
          break;
        }
        case 4:  // OP_CODE_START_LISTENING_TO_ANIMATED_NODE_VALUE(tag)
          opStartListening(nextInt());
          break;
        case 5:  // OP_CODE_STOP_LISTENING_TO_ANIMATED_NODE_VALUE(tag)
          opStopListening(nextInt());
          break;
        case 6: {  // OP_CODE_CONNECT_ANIMATED_NODES(parentTag, childTag)
          int p = nextInt();
          int c = nextInt();
          opConnectNodes(p, c);
          break;
        }
        case 7: {  // OP_CODE_DISCONNECT_ANIMATED_NODES(parentTag, childTag)
          int p = nextInt();
          int c = nextInt();
          opDisconnectNodes(p, c);
          break;
        }
        case 8: {  // OP_CODE_START_ANIMATING_NODE(animId, nodeTag, config, endCallback)
          int animId = nextInt();
          int nodeTag = nextInt();
          auto cfg = nextVal();
          auto cb = nextVal();
          opStartAnimating(rt, animId, nodeTag, cfg, &cb);
          break;
        }
        case 9:  // OP_CODE_STOP_ANIMATION(animId)
          opStopAnimation(nextInt());
          break;
        case 10: {  // OP_CODE_SET_ANIMATED_NODE_VALUE(tag, value)
          int tag = nextInt();
          double v = nextNum();
          opSetValue(tag, v);
          break;
        }
        case 11: {  // OP_CODE_SET_ANIMATED_NODE_OFFSET(tag, offset)
          int tag = nextInt();
          double v = nextNum();
          opSetOffset(tag, v);
          break;
        }
        case 12:  // OP_CODE_FLATTEN_ANIMATED_NODE_OFFSET(tag)
          opFlattenOffset(nextInt());
          break;
        case 13:  // OP_CODE_EXTRACT_ANIMATED_NODE_OFFSET(tag)
          opExtractOffset(nextInt());
          break;
        case 14: {  // OP_CODE_CONNECT_ANIMATED_NODE_TO_VIEW(nodeTag, viewTag)
          int nt = nextInt();
          int vt = nextInt();
          opConnectToView(nt, vt);
          break;
        }
        case 15: {  // OP_CODE_DISCONNECT_ANIMATED_NODE_FROM_VIEW(nodeTag, viewTag)
          int nt = nextInt();
          int vt = nextInt();
          opDisconnectFromView(nt, vt);
          break;
        }
        case 16:  // OP_CODE_RESTORE_DEFAULT_VALUES(tag)
          opRestoreDefaultValues(nextInt());
          break;
        case 17:  // OP_CODE_DROP_ANIMATED_NODE(tag)
          opDropNode(nextInt());
          break;
        case 18: {  // OP_CODE_ADD_ANIMATED_EVENT_TO_VIEW(viewTag, eventName, mapping)
          int vt = nextInt();
          std::string evName = nextStr();
          auto mapping = nextVal();
          opAddEvent(rt, vt, evName, mapping);
          break;
        }
        case 19: {  // OP_CODE_REMOVE_ANIMATED_EVENT_FROM_VIEW(viewTag, eventName, animatedNodeTag)
          int vt = nextInt();
          std::string evName = nextStr();
          (void)nextInt();
          opRemoveEvent(vt, evName);
          break;
        }
        case 20:  // OP_CODE_ADD_LISTENER(eventName)
          (void)nextStr();
          break;
        case 21:  // OP_CODE_REMOVE_LISTENERS(count)
          (void)nextInt();
          break;
        default:
          i = len;  // unknown opcode: stop decoding to avoid desyncing stream
          break;
      }
    }
    return jsi::Value::undefined();
  });
  nativeAnim->addEventEmitterMethods();
  registerModule("NativeAnimatedModule", nativeAnim);
}

} // namespace openpeach
