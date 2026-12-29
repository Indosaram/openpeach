#include "native_module_registry.h"
#include "embedded_js_gen.h"

#include <cstdlib>
#include <memory>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace openpeach {

void NativeModuleRegistry::registerThirdPartyModules() {
  // 1. RNLocalize (react-native-localize@3.7.0 NativeRNLocalize.ts — driven by --locale / --timezone inputs;
  //    usesAutoDateAndTime & usesAutoTimeZone remain honestly unavailable in headless host)
  auto parseLocaleParts = [this]() -> std::pair<std::string, std::string> {
    std::string raw = state_.config.locale;
    if (raw.empty()) return {"", ""};
    for (char& ch : raw) {
      if (ch == '_') ch = '-';
    }
    auto dash = raw.find('-');
    if (dash == std::string::npos) {
      return {raw, ""};
    }
    return {raw.substr(0, dash), raw.substr(dash + 1)};
  };
  auto rnLocalize = std::make_shared<LoggedModuleHostObject>(state_, "RNLocalize", ModuleStatus::Implemented);
  rnLocalize->addMethod("getCalendar", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.first.empty()) {
      state_.logModule("method", "RNLocalize", "getCalendar", false, "unavailable: --locale not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getCalendar unavailable (--locale not provided)");
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "gregorian"));
  });
  rnLocalize->addMethod("getCountry", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.second.empty()) {
      state_.logModule("method", "RNLocalize", "getCountry", false, "unavailable: --locale with region not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getCountry unavailable (--locale not provided)");
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, parts.second));
  });
  rnLocalize->addMethod("getCurrencies", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.second.empty()) {
      state_.logModule("method", "RNLocalize", "getCurrencies", false, "unavailable: --locale with region not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getCurrencies unavailable (--locale not provided)");
    }
    static const std::unordered_map<std::string, std::string> kCurrencyByCountry = {
        {"US", "USD"}, {"GB", "GBP"}, {"KR", "KRW"}, {"JP", "JPY"}, {"CA", "CAD"},
        {"AU", "AUD"}, {"DE", "EUR"}, {"FR", "EUR"}, {"BR", "BRL"}, {"CN", "CNY"},
    };
    auto it = kCurrencyByCountry.find(parts.second);
    jsi::Array arr(rt, it != kCurrencyByCountry.end() ? 1 : 0);
    if (it != kCurrencyByCountry.end()) {
      arr.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, it->second));
    }
    return jsi::Value(rt, arr);
  });
  rnLocalize->addMethod("getLocales", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.first.empty()) {
      state_.logModule("method", "RNLocalize", "getLocales", false, "unavailable: --locale not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getLocales unavailable (--locale not provided)");
    }
    std::string tag = parts.second.empty() ? parts.first : (parts.first + "-" + parts.second);
    jsi::Array arr(rt, 1);
    jsi::Object loc(rt);
    loc.setProperty(rt, "languageCode", jsi::String::createFromUtf8(rt, parts.first));
    loc.setProperty(rt, "countryCode", jsi::String::createFromUtf8(rt, parts.second));
    loc.setProperty(rt, "languageTag", jsi::String::createFromUtf8(rt, tag));
    loc.setProperty(rt, "isRTL", state_.forceRTL);
    arr.setValueAtIndex(rt, 0, std::move(loc));
    return jsi::Value(rt, arr);
  });
  rnLocalize->addMethod("getNumberFormatSettings", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.first.empty()) {
      state_.logModule("method", "RNLocalize", "getNumberFormatSettings", false, "unavailable: --locale not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getNumberFormatSettings unavailable (--locale not provided)");
    }
    static const std::unordered_set<std::string> kCommaDecimalCountries = {
        "DE", "ES", "IT", "BR", "NL", "PL", "TR", "VN", "ID", "AR", "CL", "CO", "PT",
    };
    static const std::unordered_set<std::string> kSpaceGroupingCountries = {"FR", "RU", "SE", "FI", "NO"};
    std::string dec = ".";
    std::string grp = ",";
    if (kSpaceGroupingCountries.count(parts.second) > 0) {
      dec = ",";
      grp = " ";
    } else if (kCommaDecimalCountries.count(parts.second) > 0) {
      dec = ",";
      grp = ".";
    }
    jsi::Object s(rt);
    s.setProperty(rt, "decimalSeparator", jsi::String::createFromUtf8(rt, dec));
    s.setProperty(rt, "groupingSeparator", jsi::String::createFromUtf8(rt, grp));
    return jsi::Value(rt, s);
  });
  rnLocalize->addMethod("getTemperatureUnit", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.second.empty()) {
      state_.logModule("method", "RNLocalize", "getTemperatureUnit", false, "unavailable: --locale with region not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getTemperatureUnit unavailable (--locale not provided)");
    }
    static const std::unordered_set<std::string> kFahrenheitCountries = {"US", "BS", "BZ", "KY", "PW"};
    std::string unit = kFahrenheitCountries.count(parts.second) > 0 ? "fahrenheit" : "celsius";
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, unit));
  });
  rnLocalize->addMethod("getTimeZone", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::string tz = state_.config.timezone;
    if (tz.empty()) {
      const char* envTz = std::getenv("TZ");
      if (envTz && *envTz) tz = envTz;
    }
    if (tz.empty()) {
      state_.logModule("method", "RNLocalize", "getTimeZone", false, "unavailable: --timezone not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.getTimeZone unavailable (--timezone not provided)");
    }
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, tz));
  });
  rnLocalize->addMethod("uses24HourClock", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.second.empty()) {
      state_.logModule("method", "RNLocalize", "uses24HourClock", false, "unavailable: --locale with region not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.uses24HourClock unavailable (--locale not provided)");
    }
    static const std::unordered_set<std::string> k12HourCountries = {"US", "CA", "AU", "NZ", "PH", "IN", "EG", "SA", "CO", "PK"};
    return jsi::Value(k12HourCountries.count(parts.second) == 0);
  });
  rnLocalize->addMethod("usesMetricSystem", [this, parseLocaleParts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    auto parts = parseLocaleParts();
    if (parts.second.empty()) {
      state_.logModule("method", "RNLocalize", "usesMetricSystem", false, "unavailable: --locale with region not provided");
      throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.usesMetricSystem unavailable (--locale not provided)");
    }
    static const std::unordered_set<std::string> kImperialCountries = {"US", "LR", "MM"};
    return jsi::Value(kImperialCountries.count(parts.second) == 0);
  });
  rnLocalize->addMethod("usesAutoDateAndTime", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    bool enabled = false;
    if (state_.systemBoundary && state_.systemBoundary->getAutoDateAndTime(enabled)) {
      return jsi::Value(enabled);
    }
    state_.logModule("method", "RNLocalize", "usesAutoDateAndTime", false, "unavailable: OS clock auto-sync setting unavailable");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.usesAutoDateAndTime unavailable");
  });
  rnLocalize->addMethod("usesAutoTimeZone", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    bool enabled = false;
    if (state_.systemBoundary && state_.systemBoundary->getAutoTimeZone(enabled)) {
      return jsi::Value(enabled);
    }
    state_.logModule("method", "RNLocalize", "usesAutoTimeZone", false, "unavailable: OS timezone auto-sync setting unavailable");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNLocalize.usesAutoTimeZone unavailable");
  });
  registerModule("RNLocalize", rnLocalize);

  // 2. WorkletsModule (react-native-worklets@0.13.0 — single-threaded worklet runtime host; prepareBundleMode unsupported -> Partial)
  auto slowAnimations = std::make_shared<bool>(false);
  auto worklets = std::make_shared<LoggedModuleHostObject>(state_, "WorkletsModule", ModuleStatus::Partial);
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
  worklets->addMethod("prepareBundleMode", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("WorkletsModule", "prepareBundleMode", "Separate worklet bundle runtime not supported in single-runtime host");
    return jsi::Value(false);
  });
  worklets->addMethod("toggleSlowAnimationsOnUIRuntime", [slowAnimations](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *slowAnimations = !(*slowAnimations);
    return jsi::Value(*slowAnimations);
  });
  worklets->addMethod("start", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (!state_.workletsInstalled) {
      throw jsi::JSError(rt, "WorkletsModule.start called before installTurboModule");
    }
    state_.workletsStarted = true;
    return jsi::Value(true);
  });
  registerModule("WorkletsModule", worklets);

  // 3. ReanimatedModule (react-native-reanimated@4.7.1 — complete proxy for styles, sensors, CSS animations/transitions)
  auto reanimated = std::make_shared<LoggedModuleHostObject>(state_, "ReanimatedModule", ModuleStatus::Implemented);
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

  // 4. RNCSafeAreaContext (react-native-safe-area-context@5.10.0)
  auto safeArea = std::make_shared<LoggedModuleHostObject>(state_, "RNCSafeAreaContext", ModuleStatus::Implemented);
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

  // 5. RNBootSplash (react-native-bootsplash@6.3.11)
  auto splashVisible = std::make_shared<bool>(true);
  auto bootSplash = std::make_shared<LoggedModuleHostObject>(state_, "RNBootSplash", ModuleStatus::Implemented);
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

  // 6. RNNavigationBar (@zoontek/react-native-navigation-bar@1.1.1)
  auto navBar = std::make_shared<LoggedModuleHostObject>(state_, "RNNavigationBar", ModuleStatus::Implemented);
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
}

} // namespace openpeach
