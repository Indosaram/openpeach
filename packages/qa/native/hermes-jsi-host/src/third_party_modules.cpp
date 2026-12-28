#include "native_module_registry.h"
#include "embedded_js_gen.h"
#include "watermelon_sqlite.h"

#include <cstdio>
#include <cstdlib>
#include <memory>
#include <string>
#include <unordered_map>

namespace openpeach {

void NativeModuleRegistry::registerThirdPartyModules() {
  // 1. RNGestureHandlerModule (react-native-gesture-handler@3.3.0 NativeRNGestureHandlerModule.ts)
  auto rngh = std::make_shared<LoggedModuleHostObject>(state_, "RNGestureHandlerModule", false);
  rngh->addMethod("createGestureHandler", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = count >= 1 && args[0].isString() ? args[0].getString(rt).utf8(rt) : "";
    int tag = count >= 2 && args[1].isNumber() ? static_cast<int>(args[1].getNumber()) : 0;
    std::string cfg = count >= 3 ? jsValueSummary(rt, args[2]) : "{}";
    state_.gestureHandlers[tag] = GestureHandlerRecord{name, tag, -1, 0, cfg, ""};
    return jsi::Value::undefined();
  });
  rngh->addMethod("attachGestureHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = count >= 1 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
    int viewTag = count >= 2 && args[1].isNumber() ? static_cast<int>(args[1].getNumber()) : -1;
    int actionType = count >= 3 && args[2].isNumber() ? static_cast<int>(args[2].getNumber()) : 0;
    auto it = state_.gestureHandlers.find(tag);
    if (it != state_.gestureHandlers.end()) {
      it->second.attachedView = viewTag;
      it->second.actionType = actionType;
    }
    return jsi::Value::undefined();
  });
  rngh->addMethod("setGestureHandlerConfig", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = count >= 1 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
    std::string cfg = count >= 2 ? jsValueSummary(rt, args[1]) : "{}";
    auto it = state_.gestureHandlers.find(tag);
    if (it != state_.gestureHandlers.end()) it->second.configSummary = cfg;
    return jsi::Value::undefined();
  });
  rngh->addMethod("updateGestureHandlerConfig", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = count >= 1 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
    std::string cfg = count >= 2 ? jsValueSummary(rt, args[1]) : "{}";
    auto it = state_.gestureHandlers.find(tag);
    if (it != state_.gestureHandlers.end()) it->second.configSummary = cfg;
    return jsi::Value::undefined();
  });
  rngh->addMethod("configureRelations", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = count >= 1 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
    std::string rel = count >= 2 ? jsValueSummary(rt, args[1]) : "{}";
    auto it = state_.gestureHandlers.find(tag);
    if (it != state_.gestureHandlers.end()) it->second.relationsSummary = rel;
    return jsi::Value::undefined();
  });
  rngh->addMethod("dropGestureHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = count >= 1 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
    state_.gestureHandlers.erase(tag);
    return jsi::Value::undefined();
  });
  // react-native-gesture-handler@3.3.0 RNGestureHandlerModule.kt: flushOperations() flushes queued UI operations;
  // our host applies handler mutations immediately synchronously.
  rngh->addMethod("flushOperations", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("RNGestureHandlerModule", "flushOperations",
        "react-native-gesture-handler@3.3.0 RNGestureHandlerModule.kt: operations already applied synchronously");
    return jsi::Value::undefined();
  });
  rngh->addMethod("installUIRuntimeBindings", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    // No separate native UI-thread Reanimated runtime is attached in headless JSI mode.
    return jsi::Value(false);
  });
  registerModule("RNGestureHandlerModule", rngh);

  // 2. RNDeviceInfo (react-native-device-info@11.1.0 — partial: exposes real device preset constants & startup sync methods)
  auto rnDeviceInfo = std::make_shared<LoggedModuleHostObject>(state_, "RNDeviceInfo", true);
  auto makeRnDeviceInfoConstants = [this](jsi::Runtime& rt) {
    jsi::Object c(rt);
    bool isTablet = state_.config.formFactor == "tablet";
    std::string sysName = state_.config.platform == "ios" ? "iOS" : "Android";
    c.setProperty(rt, "appName", jsi::String::createFromUtf8(rt, state_.config.appName.empty() ? "App" : state_.config.appName));
    c.setProperty(rt, "appVersion", jsi::String::createFromUtf8(rt, "0.0.0"));
    c.setProperty(rt, "brand", jsi::String::createFromUtf8(rt, state_.config.brand));
    c.setProperty(rt, "buildNumber", jsi::String::createFromUtf8(rt, "1"));
    c.setProperty(rt, "bundleId", jsi::String::createFromUtf8(rt, "openpeach.host.app"));
    c.setProperty(rt, "deviceId", jsi::String::createFromUtf8(rt, state_.config.modelName));
    c.setProperty(rt, "deviceType", jsi::String::createFromUtf8(rt, isTablet ? "Tablet" : "Handset"));
    c.setProperty(rt, "isTablet", isTablet);
    c.setProperty(rt, "isLowRamDevice", false);
    c.setProperty(rt, "isDisplayZoomed", false);
    c.setProperty(rt, "model", jsi::String::createFromUtf8(rt, state_.config.modelName));
    c.setProperty(rt, "systemName", jsi::String::createFromUtf8(rt, sysName));
    c.setProperty(rt, "systemVersion", jsi::String::createFromUtf8(rt, state_.config.osVersion));
    return c;
  };
  rnDeviceInfo->addMethod("getConstants", [makeRnDeviceInfoConstants](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, makeRnDeviceInfoConstants(rt));
  });
  rnDeviceInfo->addConstant("appName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appName.empty() ? "App" : state_.config.appName));
  });
  rnDeviceInfo->addConstant("appVersion", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "0.0.0")); });
  rnDeviceInfo->addConstant("brand", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.brand)); });
  rnDeviceInfo->addConstant("buildNumber", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "1")); });
  rnDeviceInfo->addConstant("bundleId", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "openpeach.host.app")); });
  rnDeviceInfo->addConstant("deviceId", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName)); });
  rnDeviceInfo->addConstant("deviceType", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.formFactor == "tablet" ? "Tablet" : "Handset"));
  });
  rnDeviceInfo->addConstant("isTablet", [this](jsi::Runtime&) { return jsi::Value(state_.config.formFactor == "tablet"); });
  rnDeviceInfo->addConstant("isLowRamDevice", [](jsi::Runtime&) { return jsi::Value(false); });
  rnDeviceInfo->addConstant("isDisplayZoomed", [](jsi::Runtime&) { return jsi::Value(false); });
  rnDeviceInfo->addConstant("model", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName)); });
  rnDeviceInfo->addConstant("systemName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.platform == "ios" ? "iOS" : "Android"));
  });
  rnDeviceInfo->addConstant("systemVersion", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.osVersion)); });
  rnDeviceInfo->addMethod("hasSystemFeatureSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    // Headless host does not provide Android telephony/hardware features.
    return jsi::Value(false);
  });
  rnDeviceInfo->addMethod("getSystemManufacturerSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer));
  });
  rnDeviceInfo->addMethod("getUniqueIdSync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "openpeach-host-device-0"));
  });
  rnDeviceInfo->addMethod("isEmulatorSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rnDeviceInfo->addMethod("getApiLevelSync", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    int apiLevel = 35;
    if (!state_.config.osVersion.empty()) {
      int major = std::atoi(state_.config.osVersion.c_str());
      if (major >= 10) apiLevel = major + 20;
    }
    return jsi::Value(apiLevel);
  });
  rnDeviceInfo->addMethod("getFontScaleSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(1.0);
  });
  rnDeviceInfo->addMethod("getDeviceNameSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName));
  });
  rnDeviceInfo->addEventEmitterMethods();
  registerModule("RNDeviceInfo", rnDeviceInfo);

  // 3. RNLocalize (react-native-localize@3.7.0 NativeRNLocalize.ts — partial: openAppLanguageSettings unimplemented)
  auto rnLocalize = std::make_shared<LoggedModuleHostObject>(state_, "RNLocalize", true);
  rnLocalize->addMethod("getCalendar", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "gregorian"));
  });
  rnLocalize->addMethod("getCountry", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "US"));
  });
  rnLocalize->addMethod("getCurrencies", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Array arr(rt, 1);
    arr.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, "USD"));
    return jsi::Value(rt, arr);
  });
  rnLocalize->addMethod("getLocales", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Array arr(rt, 1);
    jsi::Object loc(rt);
    loc.setProperty(rt, "languageCode", jsi::String::createFromUtf8(rt, "en"));
    loc.setProperty(rt, "countryCode", jsi::String::createFromUtf8(rt, "US"));
    loc.setProperty(rt, "languageTag", jsi::String::createFromUtf8(rt, "en-US"));
    loc.setProperty(rt, "isRTL", false);
    arr.setValueAtIndex(rt, 0, std::move(loc));
    return jsi::Value(rt, arr);
  });
  rnLocalize->addMethod("getNumberFormatSettings", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object s(rt);
    s.setProperty(rt, "decimalSeparator", jsi::String::createFromUtf8(rt, "."));
    s.setProperty(rt, "groupingSeparator", jsi::String::createFromUtf8(rt, ","));
    return jsi::Value(rt, s);
  });
  rnLocalize->addMethod("getTemperatureUnit", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "celsius"));
  });
  rnLocalize->addMethod("getTimeZone", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    const char* tz = std::getenv("TZ");
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, (tz && *tz) ? tz : "UTC"));
  });
  rnLocalize->addMethod("uses24HourClock", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rnLocalize->addMethod("usesMetricSystem", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rnLocalize->addMethod("usesAutoDateAndTime", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rnLocalize->addMethod("usesAutoTimeZone", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  registerModule("RNLocalize", rnLocalize);

  // 4. BugsnagReactNative (@bugsnag/react-native@8.4.0 — partial: real in-memory telemetry state)
  auto bugsnag = std::make_shared<LoggedModuleHostObject>(state_, "BugsnagReactNative", true);
  bugsnag->addMethod("configure", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object cfg(rt);
    cfg.setProperty(rt, "apiKey", jsi::String::createFromUtf8(rt, "00000000000000000000000000000000"));
    cfg.setProperty(rt, "releaseStage", jsi::String::createFromUtf8(rt, "production"));
    cfg.setProperty(rt, "autoDetectErrors", false);
    cfg.setProperty(rt, "autoTrackSessions", false);
    cfg.setProperty(rt, "enabledBreadcrumbTypes", jsi::Array(rt, 0));
    return jsi::Value(rt, cfg);
  });
  bugsnag->addMethod("leaveBreadcrumb", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1) state_.bugsnag.breadcrumbs.push_back(jsValueSummary(rt, args[0]));
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("updateContext", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    state_.bugsnag.context = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("updateUser", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    state_.bugsnag.userId = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    state_.bugsnag.userEmail = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    state_.bugsnag.userName = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("addMetadata", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString()) {
      state_.bugsnag.metadata[args[0].asString(rt).utf8(rt)] = jsValueSummary(rt, args[1]);
    }
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("clearMetadata", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      state_.bugsnag.metadata.erase(args[0].asString(rt).utf8(rt));
    }
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("addFeatureFlags", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
      auto arr = args[0].asObject(rt).asArray(rt);
      for (size_t i = 0; i < arr.size(rt); ++i) {
        auto item = arr.getValueAtIndex(rt, i);
        if (item.isObject() && item.asObject(rt).hasProperty(rt, "name")) {
          std::string name = item.asObject(rt).getProperty(rt, "name").asString(rt).utf8(rt);
          std::string variant = item.asObject(rt).hasProperty(rt, "variant")
              ? jsValueSummary(rt, item.asObject(rt).getProperty(rt, "variant")) : "";
          state_.bugsnag.featureFlags[name] = variant;
        }
      }
    }
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("clearFeatureFlag", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) state_.bugsnag.featureFlags.erase(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("clearFeatureFlags", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.bugsnag.featureFlags.clear();
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("startSession", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.bugsnag.sessionActive = true;
    state_.bugsnag.sessionPaused = false;
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("pauseSession", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.bugsnag.sessionPaused = true;
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("resumeSession", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.bugsnag.sessionPaused = false;
    return jsi::Value::undefined();
  });
  bugsnag->addEventEmitterMethods();
  registerModule("BugsnagReactNative", bugsnag);

  // 5. WMDatabaseBridge & WMDatabaseJSIBridge (@nozbe/watermelondb@0.28.1-0 — real SQLite3 JSI adapter)
  auto wmBridge = std::make_shared<LoggedModuleHostObject>(state_, "WMDatabaseBridge", true);
  wmBridge->addMethod("initializeJSI", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    openpeach::installWatermelonJsi(rt, state_.config.storageDir);
    return jsi::Value::undefined();
  });
  registerModule("WMDatabaseBridge", wmBridge);

  auto wmJsiBridge = std::make_shared<LoggedModuleHostObject>(state_, "WMDatabaseJSIBridge", false);
  wmJsiBridge->addMethod("install", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    openpeach::installWatermelonJsi(rt, state_.config.storageDir);
    return jsi::Value::undefined();
  });
  registerModule("WMDatabaseJSIBridge", wmJsiBridge);

  // 6. NitroModules (react-native-nitro-modules@0.37.1 — partial: MMKVFactory & MMKVPlatformContext for react-native-mmkv@4.3.2)
  auto nitro = std::make_shared<LoggedModuleHostObject>(state_, "NitroModules", true);
  nitro->addMethod("install", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    const std::string baseDir = state_.config.storageDir.empty()
        ? "/tmp/openpeach-mmkv"
        : (state_.config.storageDir + "/mmkv");
    jsi::Value factoryVal = rt.evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(embedded_js::k_nitro_mmkv_bootstrap),
        "openpeach://nitro_mmkv_bootstrap.js");
    if (factoryVal.isObject() && factoryVal.asObject(rt).isFunction(rt)) {
      factoryVal.asObject(rt).asFunction(rt).call(
          rt,
          rt.global(),
          jsi::String::createFromUtf8(rt, baseDir),
          state_.makeJsRecordCallFn(rt),
          state_.makeJsRecordNoopFn(rt));
    }
    return jsi::Value::undefined();
  });
  registerModule("NitroModules", nitro);

  // 7. SSLPinning (Rocket.Chat 4.79.0 app/lib/native/NativeSSLPinningAndroid.ts — partial)
  auto sslPinning = std::make_shared<LoggedModuleHostObject>(state_, "SSLPinning", true);
  sslPinning->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Object(rt));
  });
  sslPinning->addMethod("removeCertificate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      state_.sslCertificates.erase(args[0].asString(rt).utf8(rt));
    } else {
      state_.sslCertificates.clear();
    }
    if (!state_.config.storageDir.empty()) {
      std::remove((state_.config.storageDir + "/ssl_cert.pem").c_str());
    }
    return jsi::Value::undefined();
  });
  registerModule("SSLPinning", sslPinning);

  // 8. WorkletsModule (react-native-worklets@0.13.0 — partial: single-threaded serializable/synchronizable host implementation)
  auto worklets = std::make_shared<LoggedModuleHostObject>(state_, "WorkletsModule", true);
  worklets->addMethod("installTurboModule", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Value factoryVal = rt.evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(embedded_js::k_worklets_bootstrap),
        "openpeach://worklets_bootstrap.js");
    if (factoryVal.isObject() && factoryVal.asObject(rt).isFunction(rt)) {
      factoryVal.asObject(rt).asFunction(rt).call(
          rt,
          rt.global(),
          state_.makeJsRecordCallFn(rt),
          state_.makeJsRecordNoopFn(rt));
      state_.workletsInstalled = true;
      return jsi::Value(true);
    }
    return jsi::Value(false);
  });
  worklets->addMethod("prepareBundleMode", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(false);
  });
  worklets->addMethod("toggleSlowAnimationsOnUIRuntime", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(false);
  });
  worklets->addMethod("start", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (!state_.workletsInstalled) {
      throw jsi::JSError(rt, "WorkletsModule.start called before installTurboModule");
    }
    state_.workletsStarted = true;
    return jsi::Value(true);
  });
  registerModule("WorkletsModule", worklets);

  // 9. ReanimatedModule (react-native-reanimated@4.7.1 — partial: in-memory proxy for startup & style registration)
  auto reanimated = std::make_shared<LoggedModuleHostObject>(state_, "ReanimatedModule", true);
  reanimated->addMethod("installTurboModule", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Value factoryVal = rt.evaluateJavaScript(
        std::make_shared<jsi::StringBuffer>(embedded_js::k_reanimated_bootstrap),
        "openpeach://reanimated_bootstrap.js");
    if (factoryVal.isObject() && factoryVal.asObject(rt).isFunction(rt)) {
      factoryVal.asObject(rt).asFunction(rt).call(
          rt,
          rt.global(),
          state_.makeJsRecordCallFn(rt),
          state_.makeJsRecordNoopFn(rt));
      return jsi::Value(true);
    }
    return jsi::Value(false);
  });
  registerModule("ReanimatedModule", reanimated);

  // 10. RNCClipboard (@react-native-clipboard/clipboard@1.16.3 — partial: real in-memory string clipboard)
  auto clipboardContent = std::make_shared<std::string>();
  auto clipboardListenerActive = std::make_shared<bool>(false);
  auto clipboard = std::make_shared<LoggedModuleHostObject>(state_, "RNCClipboard", true);
  clipboard->addMethod("getString", [clipboardContent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::String::createFromUtf8(rt, *clipboardContent));
  });
  clipboard->addMethod("setString", [clipboardContent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) *clipboardContent = args[0].asString(rt).utf8(rt);
    else clipboardContent->clear();
    return jsi::Value::undefined();
  });
  clipboard->addMethod("hasString", [clipboardContent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(!clipboardContent->empty()));
  });
  clipboard->addMethod("hasImage", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(false));
  });
  clipboard->addMethod("setListener", [clipboardListenerActive](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *clipboardListenerActive = true;
    return jsi::Value::undefined();
  });
  clipboard->addMethod("removeListener", [clipboardListenerActive](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *clipboardListenerActive = false;
    return jsi::Value::undefined();
  });
  clipboard->addEventEmitterMethods();
  registerModule("RNCClipboard", clipboard);

  // 11. RNCSafeAreaContext (react-native-safe-area-context@5.10.0 — complete: metrics from device preset CLI flags)
  auto safeArea = std::make_shared<LoggedModuleHostObject>(state_, "RNCSafeAreaContext", false);
  safeArea->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object insets(rt);
    insets.setProperty(rt, "top", state_.config.insetTop);
    insets.setProperty(rt, "right", state_.config.insetRight);
    insets.setProperty(rt, "bottom", state_.config.insetBottom);
    insets.setProperty(rt, "left", state_.config.insetLeft);

    jsi::Object frame(rt);
    frame.setProperty(rt, "x", 0.0);
    frame.setProperty(rt, "y", 0.0);
    frame.setProperty(rt, "width", state_.config.width);
    frame.setProperty(rt, "height", state_.config.height);

    jsi::Object metrics(rt);
    metrics.setProperty(rt, "insets", std::move(insets));
    metrics.setProperty(rt, "frame", std::move(frame));

    jsi::Object constants(rt);
    constants.setProperty(rt, "initialWindowMetrics", std::move(metrics));
    return jsi::Value(rt, std::move(constants));
  });
  registerModule("RNCSafeAreaContext", safeArea);

  // 12. RNCookieManagerAndroid / RNCookieManagerIOS (@react-native-cookies/cookies@6.2.1 — partial)
  auto cookieJar = std::make_shared<std::unordered_map<std::string, std::unordered_map<std::string, std::string>>>();
  auto buildCookieModule = [this, cookieJar](const std::string& modName) {
    auto mod = std::make_shared<LoggedModuleHostObject>(state_, modName, true);
    mod->addMethod("get", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      jsi::Object res(rt);
      auto it = cookieJar->find(url);
      if (it != cookieJar->end()) {
        for (const auto& kv : it->second) {
          jsi::Object c(rt);
          c.setProperty(rt, "name", jsi::String::createFromUtf8(rt, kv.first));
          c.setProperty(rt, "value", jsi::String::createFromUtf8(rt, kv.second));
          res.setProperty(rt, kv.first.c_str(), std::move(c));
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
    });
    mod->addMethod("set", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      bool stored = false;
      if (count >= 2 && args[0].isString() && args[1].isObject()) {
        std::string url = args[0].asString(rt).utf8(rt);
        jsi::Object cookie = args[1].asObject(rt);
        if (cookie.hasProperty(rt, "name") && cookie.hasProperty(rt, "value")) {
          (*cookieJar)[url][cookie.getProperty(rt, "name").asString(rt).utf8(rt)] =
              cookie.getProperty(rt, "value").asString(rt).utf8(rt);
          stored = true;
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(stored));
    });
    mod->addMethod("getAll", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      jsi::Object res(rt);
      for (const auto& u : *cookieJar) {
        for (const auto& kv : u.second) {
          jsi::Object c(rt);
          c.setProperty(rt, "name", jsi::String::createFromUtf8(rt, kv.first));
          c.setProperty(rt, "value", jsi::String::createFromUtf8(rt, kv.second));
          res.setProperty(rt, kv.first.c_str(), std::move(c));
        }
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
    });
    mod->addMethod("clearAll", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      cookieJar->clear();
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(true));
    });
    mod->addMethod("clearByName", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      bool removed = false;
      if (count >= 2 && args[0].isString() && args[1].isString()) {
        auto it = cookieJar->find(args[0].asString(rt).utf8(rt));
        if (it != cookieJar->end()) removed = it->second.erase(args[1].asString(rt).utf8(rt)) > 0;
      }
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(removed));
    });
    mod->addMethod("removeSessionCookies", [cookieJar](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      bool had = !cookieJar->empty();
      cookieJar->clear();
      auto promise = rt.global().getPropertyAsObject(rt, "Promise");
      return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(had));
    });
    return mod;
  };
  registerModule("RNCookieManagerAndroid", buildCookieModule("RNCookieManagerAndroid"));
  registerModule("RNCookieManagerIOS", buildCookieModule("RNCookieManagerIOS"));

  // 13. RNCWebViewModule (react-native-webview@14.0.1 — partial)
  registerModule("RNCWebViewModule", std::make_shared<LoggedModuleHostObject>(state_, "RNCWebViewModule", true));

  // 14. RNCImageCropPicker (RocketChat/react-native-image-crop-picker@47092e8 — partial)
  registerModule("RNCImageCropPicker", std::make_shared<LoggedModuleHostObject>(state_, "RNCImageCropPicker", true));

  // 15. RNCAsyncStorage (@react-native-async-storage/async-storage@2.2.0 — complete: real in-memory KV storage)
  auto asyncStore = std::make_shared<std::unordered_map<std::string, std::string>>();
  auto asyncStorage = std::make_shared<LoggedModuleHostObject>(state_, "RNCAsyncStorage", false);
  asyncStorage->addMethod("multiGet", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    jsi::Array keys = (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt))
        ? args[0].asObject(rt).asArray(rt) : jsi::Array(rt, 0);
    size_t n = keys.size(rt);
    jsi::Array result(rt, n);
    for (size_t i = 0; i < n; ++i) {
      std::string k = keys.getValueAtIndex(rt, i).asString(rt).utf8(rt);
      jsi::Array pair(rt, 2);
      pair.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, k));
      auto it = asyncStore->find(k);
      if (it != asyncStore->end()) pair.setValueAtIndex(rt, 1, jsi::String::createFromUtf8(rt, it->second));
      else pair.setValueAtIndex(rt, 1, jsi::Value::null());
      result.setValueAtIndex(rt, i, std::move(pair));
    }
    if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(result));
    }
    return jsi::Value::undefined();
  });
  asyncStorage->addMethod("multiSet", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
      jsi::Array pairs = args[0].asObject(rt).asArray(rt);
      for (size_t i = 0; i < pairs.size(rt); ++i) {
        jsi::Array pair = pairs.getValueAtIndex(rt, i).asObject(rt).asArray(rt);
        if (pair.size(rt) >= 2 && pair.getValueAtIndex(rt, 0).isString() && pair.getValueAtIndex(rt, 1).isString()) {
          (*asyncStore)[pair.getValueAtIndex(rt, 0).asString(rt).utf8(rt)] =
              pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt);
        }
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  asyncStorage->addMethod("multiRemove", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
      jsi::Array keys = args[0].asObject(rt).asArray(rt);
      for (size_t i = 0; i < keys.size(rt); ++i) {
        if (keys.getValueAtIndex(rt, i).isString()) asyncStore->erase(keys.getValueAtIndex(rt, i).asString(rt).utf8(rt));
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  asyncStorage->addMethod("multiMerge", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isArray(rt)) {
      jsi::Array pairs = args[0].asObject(rt).asArray(rt);
      for (size_t i = 0; i < pairs.size(rt); ++i) {
        jsi::Array pair = pairs.getValueAtIndex(rt, i).asObject(rt).asArray(rt);
        if (pair.size(rt) >= 2 && pair.getValueAtIndex(rt, 0).isString() && pair.getValueAtIndex(rt, 1).isString()) {
          (*asyncStore)[pair.getValueAtIndex(rt, 0).asString(rt).utf8(rt)] =
              pair.getValueAtIndex(rt, 1).asString(rt).utf8(rt);
        }
      }
    }
    if (count >= 2 && args[1].isObject() && args[1].asObject(rt).isFunction(rt)) {
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  asyncStorage->addMethod("getAllKeys", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    jsi::Array keys(rt, asyncStore->size());
    size_t idx = 0;
    for (const auto& kv : *asyncStore) keys.setValueAtIndex(rt, idx++, jsi::String::createFromUtf8(rt, kv.first));
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isFunction(rt)) {
      args[0].asObject(rt).asFunction(rt).call(rt, jsi::Value::null(), std::move(keys));
    }
    return jsi::Value::undefined();
  });
  asyncStorage->addMethod("clear", [asyncStore](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    asyncStore->clear();
    if (count >= 1 && args[0].isObject() && args[0].asObject(rt).isFunction(rt)) {
      args[0].asObject(rt).asFunction(rt).call(rt, jsi::Value::null());
    }
    return jsi::Value::undefined();
  });
  registerModule("RNCAsyncStorage", asyncStorage);

  // 16. RNBootSplash (react-native-bootsplash@6.3.11 — complete: real splash visibility state + preset bar heights)
  auto splashVisible = std::make_shared<bool>(true);
  auto bootSplash = std::make_shared<LoggedModuleHostObject>(state_, "RNBootSplash", false);
  bootSplash->addMethod("getConstants", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "darkModeEnabled", state_.colorScheme == "dark");
    c.setProperty(rt, "logoSizeRatio", 1.0);
    c.setProperty(rt, "navigationBarHeight", state_.config.insetBottom);
    c.setProperty(rt, "statusBarHeight", state_.config.statusBarHeight);
    return jsi::Value(rt, std::move(c));
  });
  bootSplash->addMethod("hide", [splashVisible](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    *splashVisible = false;
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  bootSplash->addMethod("isVisible", [splashVisible](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(*splashVisible));
  });
  registerModule("RNBootSplash", bootSplash);

  // 17. RNCNetInfo (@react-native-community/netinfo@12.0.1 NativeRNCNetInfo.ts — complete for offline headless host)
  auto netInfo = std::make_shared<LoggedModuleHostObject>(state_, "RNCNetInfo", false);
  netInfo->addMethod("configure", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1) state_.netInfoConfig = jsValueSummary(rt, args[0]);
    return jsi::Value::undefined();
  });
  netInfo->addMethod("getCurrentState", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    // Headless offline host honestly reports disconnected network state.
    jsi::Object st(rt);
    st.setProperty(rt, "type", jsi::String::createFromUtf8(rt, "none"));
    st.setProperty(rt, "isConnected", false);
    st.setProperty(rt, "isInternetReachable", false);
    st.setProperty(rt, "details", jsi::Value::null());
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(st));
  });
  netInfo->addEventEmitterMethods();
  registerModule("RNCNetInfo", netInfo);

  // 18. RNNavigationBar (@zoontek/react-native-navigation-bar@1.1.1 — real state)
  auto navBar = std::make_shared<LoggedModuleHostObject>(state_, "RNNavigationBar", false);
  auto setNavStyle = [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) state_.navBarStyle = args[0].asString(rt).utf8(rt);
    return jsi::Value::undefined();
  };
  auto setNavHidden = [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) state_.navBarHidden = args[0].getBool();
    return jsi::Value::undefined();
  };
  navBar->addMethod("setStyle", setNavStyle);
  navBar->addMethod("setBarStyle", setNavStyle);
  navBar->addMethod("setHidden", setNavHidden);
  navBar->addMethod("setBarHidden", setNavHidden);
  registerModule("RNNavigationBar", navBar);

  // 18b. KeyboardController (react-native-keyboard-controller@1.22.9 — partial: real inputMode/visibility state)
  auto kbInputMode = std::make_shared<int>(0);
  auto kbCtrl = std::make_shared<LoggedModuleHostObject>(state_, "KeyboardController", true);
  kbCtrl->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "keyboardBorderRadius", 0.0);
    return jsi::Value(rt, std::move(c));
  });
  kbCtrl->addMethod("setInputMode", [kbInputMode](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) *kbInputMode = static_cast<int>(args[0].getNumber());
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("setDefaultMode", [kbInputMode](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *kbInputMode = 0;
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("dismiss", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value::undefined();
  });
  kbCtrl->addEventEmitterMethods();
  registerModule("KeyboardController", kbCtrl);

  // 18c. RNFBAppModule, RNFBAnalyticsModule, RNFBCrashlyticsModule (@react-native-firebase/*@21.12.2 — partial: real in-memory state)
  auto rnfbListeners = std::make_shared<std::unordered_map<std::string, int>>();
  auto rnfbReady = std::make_shared<bool>(false);
  auto rnfbApp = std::make_shared<LoggedModuleHostObject>(state_, "RNFBAppModule", true);
  auto makeRnfbApps = [](jsi::Runtime& rt) {
    jsi::Array apps(rt, 1);
    jsi::Object app(rt);
    jsi::Object appCfg(rt);
    appCfg.setProperty(rt, "name", jsi::String::createFromUtf8(rt, "[DEFAULT]"));
    appCfg.setProperty(rt, "automaticDataCollectionEnabled", false);
    app.setProperty(rt, "appConfig", std::move(appCfg));
    jsi::Object opts(rt);
    opts.setProperty(rt, "apiKey", jsi::String::createFromUtf8(rt, ""));
    opts.setProperty(rt, "appId", jsi::String::createFromUtf8(rt, "openpeach"));
    opts.setProperty(rt, "projectId", jsi::String::createFromUtf8(rt, "openpeach"));
    app.setProperty(rt, "options", std::move(opts));
    apps.setValueAtIndex(rt, 0, std::move(app));
    return apps;
  };
  rnfbApp->addConstant("NATIVE_FIREBASE_APPS", makeRnfbApps);
  rnfbApp->addConstant("APPS", makeRnfbApps);
  rnfbApp->addMethod("getConstants", [makeRnfbApps](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "NATIVE_FIREBASE_APPS", makeRnfbApps(rt));
    c.setProperty(rt, "APPS", makeRnfbApps(rt));
    return jsi::Value(rt, std::move(c));
  });
  rnfbApp->addMethod("eventsAddListener", [rnfbListeners](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) (*rnfbListeners)[args[0].asString(rt).utf8(rt)] += 1;
    return jsi::Value::undefined();
  });
  rnfbApp->addMethod("eventsRemoveListener", [rnfbListeners](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      std::string ev = args[0].asString(rt).utf8(rt);
      bool all = count >= 2 && args[1].isBool() && args[1].getBool();
      if (all) rnfbListeners->erase(ev);
      else if ((*rnfbListeners)[ev] > 0) (*rnfbListeners)[ev] -= 1;
    }
    return jsi::Value::undefined();
  });
  rnfbApp->addMethod("eventsNotifyReady", [rnfbReady](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) *rnfbReady = args[0].getBool();
    return jsi::Value::undefined();
  });
  rnfbApp->addMethod("eventsGetListeners", [rnfbListeners](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object events(rt);
    int total = 0;
    for (const auto& kv : *rnfbListeners) {
      events.setProperty(rt, kv.first.c_str(), kv.second);
      total += kv.second;
    }
    jsi::Object res(rt);
    res.setProperty(rt, "listeners", total);
    res.setProperty(rt, "queued", 0);
    res.setProperty(rt, "events", std::move(events));
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
  });
  rnfbApp->addEventEmitterMethods();
  registerModule("RNFBAppModule", rnfbApp);

  auto analyticsEnabled = std::make_shared<bool>(false);
  auto analyticsEvents = std::make_shared<std::vector<std::string>>();
  auto rnfbAnalytics = std::make_shared<LoggedModuleHostObject>(state_, "RNFBAnalyticsModule", true);
  rnfbAnalytics->addMethod("setAnalyticsCollectionEnabled", [analyticsEnabled](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) *analyticsEnabled = args[0].getBool();
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbAnalytics->addMethod("logEvent", [analyticsEvents](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) analyticsEvents->push_back(args[0].asString(rt).utf8(rt));
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbAnalytics->addMethod("setUserId", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbAnalytics->addMethod("setUserProperty", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbAnalytics->addMethod("setUserProperties", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  registerModule("RNFBAnalyticsModule", rnfbAnalytics);

  auto crashlyticsEnabled = std::make_shared<bool>(false);
  auto crashlyticsLogs = std::make_shared<std::vector<std::string>>();
  auto crashlyticsAttrs = std::make_shared<std::unordered_map<std::string, std::string>>();
  auto rnfbCrashlytics = std::make_shared<LoggedModuleHostObject>(state_, "RNFBCrashlyticsModule", true);
  rnfbCrashlytics->addConstant("isCrashlyticsCollectionEnabled", [crashlyticsEnabled](jsi::Runtime&) {
    return jsi::Value(*crashlyticsEnabled);
  });
  rnfbCrashlytics->addMethod("getConstants", [crashlyticsEnabled](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "isCrashlyticsCollectionEnabled", *crashlyticsEnabled);
    return jsi::Value(rt, std::move(c));
  });
  rnfbCrashlytics->addMethod("setCrashlyticsCollectionEnabled", [crashlyticsEnabled](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isBool()) *crashlyticsEnabled = args[0].getBool();
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbCrashlytics->addMethod("log", [crashlyticsLogs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) crashlyticsLogs->push_back(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  rnfbCrashlytics->addMethod("recordError", [crashlyticsLogs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1) crashlyticsLogs->push_back(jsValueSummary(rt, args[0]));
    return jsi::Value::undefined();
  });
  rnfbCrashlytics->addMethod("setAttribute", [crashlyticsAttrs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString()) (*crashlyticsAttrs)[args[0].asString(rt).utf8(rt)] = jsValueSummary(rt, args[1]);
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  rnfbCrashlytics->addMethod("setUserId", [crashlyticsAttrs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) (*crashlyticsAttrs)["__userId"] = args[0].asString(rt).utf8(rt);
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  registerModule("RNFBCrashlyticsModule", rnfbCrashlytics);

  // 19. Expo modules from Rocket.Chat 4.79.0 package.json & bundle requireNativeModule inventory
  auto registerExpoModule = [this](const std::string& modName, bool partial = true) {
    auto m = std::make_shared<LoggedModuleHostObject>(state_, modName, partial);
    m->addConstant("__expo_module_name__", [modName](jsi::Runtime& rt) {
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, modName));
    });
    m->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      return jsi::Value(rt, jsi::Object(rt));
    });
    m->addEventEmitterMethods();
    registerModule(modName, m);
    return m;
  };

  registerExpoModule("ExpoDocumentPicker");
  registerExpoModule("ExpoWebBrowser");

  // ExpoImage (expo-image@57.0.5 — partial: getCachePathAsync returns null when uncached; clear/prefetch unimplemented)
  auto expoImage = registerExpoModule("ExpoImage");
  expoImage->addMethod("getCachePathAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::null());
  });

  // ExpoDevice (expo-device@57.0.2 — real constants from device preset)
  auto expoDevice = registerExpoModule("ExpoDevice", true);
  expoDevice->addConstant("isDevice", [](jsi::Runtime&) { return jsi::Value(false); });
  expoDevice->addConstant("brand", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.brand)); });
  expoDevice->addConstant("manufacturer", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer)); });
  expoDevice->addConstant("modelName", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName)); });
  expoDevice->addConstant("deviceName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName));
  });
  expoDevice->addConstant("osName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.platform == "ios" ? "iOS" : "Android"));
  });
  expoDevice->addConstant("osVersion", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.osVersion)); });
  expoDevice->addConstant("deviceType", [this](jsi::Runtime&) {
    return jsi::Value(state_.config.formFactor == "tablet" ? 2 : 1);
  });

  // ExpoApplication (expo-application@57.x)
  auto expoApp = registerExpoModule("ExpoApplication", true);
  expoApp->addConstant("applicationName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appName.empty() ? "App" : state_.config.appName));
  });
  expoApp->addConstant("applicationId", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "openpeach.host.app")); });
  expoApp->addConstant("nativeApplicationVersion", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "0.0.0")); });
  expoApp->addConstant("nativeBuildVersion", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "1")); });

  // ExpoKeepAwake (expo-keep-awake@57.0.2 — real tag set)
  auto expoKeepAwake = registerExpoModule("ExpoKeepAwake", false);
  expoKeepAwake->addMethod("activate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tag = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    state_.keepAwakeTags.insert(tag);
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  expoKeepAwake->addMethod("deactivate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tag = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    state_.keepAwakeTags.erase(tag);
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });

  // ExpoSystemUI (expo-system-ui@57.0.4 — real background color state)
  auto expoSystemUi = registerExpoModule("ExpoSystemUI", true);
  expoSystemUi->addMethod("getBackgroundColorAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    jsi::Value val = state_.systemUiBackgroundColor.empty()
        ? jsi::Value::null()
        : jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.systemUiBackgroundColor));
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(val));
  });
  expoSystemUi->addMethod("setBackgroundColorAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    state_.systemUiBackgroundColor = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });

  // Additional Expo modules requested via requireNativeModule during module graph evaluation (partial: action methods throw)
  registerExpoModule("ExpoAsset");
  registerExpoModule("ExpoAudio");
  registerExpoModule("ExpoCamera");
  registerExpoModule("ExpoFetchModule");
  registerExpoModule("ExpoFontLoader");
  registerExpoModule("ExpoLocalAuthentication");
  registerExpoModule("ExpoQuickLook");
  registerExpoModule("ExpoVideo");
  registerExpoModule("ExpoVideoThumbnails");

  // expo-notifications@57.0.19 native modules (partial: event emitter / in-memory badge & notification state)
  auto badgeCount = std::make_shared<int>(0);
  auto presentedNotifs = std::make_shared<std::vector<std::string>>();
  registerExpoModule("ExpoPushTokenManager");
  auto expoNotifEmitter = registerExpoModule("ExpoNotificationsEmitter");
  expoNotifEmitter->addMethod("getLastNotificationResponse", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value::null();
  });
  registerExpoModule("ExpoNotificationsHandlerModule");
  auto expoNotifPerms = registerExpoModule("ExpoNotificationPermissionsModule");
  expoNotifPerms->addMethod("getPermissionsAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object res(rt);
    res.setProperty(rt, "status", jsi::String::createFromUtf8(rt, "undetermined"));
    res.setProperty(rt, "granted", false);
    res.setProperty(rt, "canAskAgain", true);
    res.setProperty(rt, "expires", jsi::String::createFromUtf8(rt, "never"));
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(res));
  });
  registerExpoModule("ExpoNotificationScheduler");
  auto expoNotifPresenter = registerExpoModule("ExpoNotificationPresenter");
  expoNotifPresenter->addMethod("dismissAllNotificationsAsync", [presentedNotifs](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    presentedNotifs->clear();
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value::undefined());
  });
  registerExpoModule("ExpoNotificationChannelManager");
  registerExpoModule("ExpoNotificationChannelGroupManager");
  registerExpoModule("ExpoNotificationCategoriesModule");
  registerExpoModule("ExpoBackgroundNotificationTasksModule");
  registerExpoModule("ExpoTopicSubscriptionModule");
  registerExpoModule("NotificationsServerRegistrationModule");
  auto expoBadge = registerExpoModule("ExpoBadgeModule");
  expoBadge->addMethod("getBadgeCountAsync", [badgeCount](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(*badgeCount));
  });
  expoBadge->addMethod("setBadgeCountAsync", [badgeCount](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) *badgeCount = static_cast<int>(args[0].getNumber());
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, jsi::Value(true));
  });
}

} // namespace openpeach
