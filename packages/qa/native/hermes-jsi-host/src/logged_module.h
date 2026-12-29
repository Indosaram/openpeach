#pragma once

#include "host_state.h"

#include <functional>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <vector>

namespace openpeach {

enum class ModuleStatus {
  Implemented,
  Partial,
  Unavailable,
};

// Base class for genuinely implemented native modules.
// Logs EVERY property/method requested; throws on unimplemented methods (never fakes success).
class LoggedModuleHostObject : public jsi::HostObject {
 public:
  using MethodHandler = std::function<jsi::Value(
      jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t)>;
  using ConstantBuilder = std::function<jsi::Value(jsi::Runtime&)>;

  LoggedModuleHostObject(HostState& state, std::string name, bool partial = false)
      : state_(state),
        name_(std::move(name)),
        status_(partial ? ModuleStatus::Partial : ModuleStatus::Implemented) {}

  LoggedModuleHostObject(HostState& state, std::string name, ModuleStatus status)
      : state_(state), name_(std::move(name)), status_(status) {}

  bool isPartial() const { return status_ == ModuleStatus::Partial; }
  bool isUnavailable() const { return status_ == ModuleStatus::Unavailable; }
  ModuleStatus status() const { return status_; }
  void setPartial(bool partial) {
    status_ = partial ? ModuleStatus::Partial : ModuleStatus::Implemented;
  }
  void setStatus(ModuleStatus status) { status_ = status; }

  void addMethod(const std::string& methodName, MethodHandler handler) {
    methods_[methodName] = std::move(handler);
  }

  void addConstant(const std::string& propName, ConstantBuilder builder) {
    constants_[propName] = std::move(builder);
  }

  // Real React Native NativeEventEmitter listener-count tracking (RCTEventEmitter / Android NativeEventEmitter).
  void addEventEmitterMethods() {
    auto totalListeners = std::make_shared<int>(0);
    auto eventCounts = std::make_shared<std::unordered_map<std::string, int>>();
    addMethod("addListener", [totalListeners, eventCounts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      std::string ev = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
      (*eventCounts)[ev] += 1;
      *totalListeners += 1;
      return jsi::Value::undefined();
    });
    addMethod("removeListeners", [totalListeners](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
      int n = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
      *totalListeners = std::max(0, *totalListeners - n);
      return jsi::Value::undefined();
    });
  }

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override {
    std::string key = prop.utf8(rt);
    auto ov = jsOverrides_.find(key);
    if (ov != jsOverrides_.end()) {
      return jsi::Value(rt, *ov->second);
    }
    if (key == "$$typeof" || key == "Symbol(Symbol.toStringTag)" ||
        key == "then" || key == "toJSON" || key == "valueOf" ||
        key == "toString") {
      return jsi::Value::undefined();
    }
    auto cit = constants_.find(key);
    if (cit != constants_.end()) {
      return cit->second(rt);
    }
    auto it = methods_.find(key);
    if (it != methods_.end()) {
      MethodHandler handler = it->second;
      std::string modName = name_;
      HostState* st = &state_;
      bool unavail = isUnavailable();
      return jsi::Function::createFromHostFunction(
          rt,
          prop,
          0,
          [st, modName, key, handler, unavail](
              jsi::Runtime& rt,
              const jsi::Value& thisVal,
              const jsi::Value* args,
              size_t count) -> jsi::Value {
            std::ostringstream oss;
            for (size_t i = 0; i < count; ++i) {
              if (i > 0) oss << ", ";
              oss << jsValueSummary(rt, args[i]);
            }
            if (unavail) {
              st->logUnavailableModule("method", modName, key + "(" + oss.str() + ")");
            } else {
              st->logModule("method", modName, key, true, "(" + oss.str() + ")");
            }
            return handler(rt, thisVal, args, count);
          });
    }
    // Unimplemented method (or unmapped property on an unavailable module): log and return a function that throws on call.
    if (isUnavailable()) {
      state_.logUnavailableModule("method", name_, key + " (unavailable property)");
    } else {
      state_.logModule("method", name_, key, false, "unimplemented property/method accessed");
    }
    std::string modName = name_;
    HostState* st = &state_;
    bool unavail = isUnavailable();
    return jsi::Function::createFromHostFunction(
        rt,
        prop,
        0,
        [st, modName, key, unavail](
            jsi::Runtime& rt,
            const jsi::Value&,
            const jsi::Value*,
            size_t) -> jsi::Value {
          if (unavail) {
            st->logUnavailableModule("method", modName, key + " called -> throwing JSError");
            throw jsi::JSError(rt, "OpenPeach JSI Host: unavailable native method " + modName + "." + key);
          }
          st->logModule("method", modName, key, false, "called -> throwing JSError");
          throw jsi::JSError(rt, "OpenPeach JSI Host: unimplemented native method " + modName + "." + key);
        });
  }

  void set(jsi::Runtime& rt, const jsi::PropNameID& prop, const jsi::Value& value) override {
    std::string key = prop.utf8(rt);
    jsOverrides_[key] = std::make_shared<jsi::Value>(rt, value);
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime& rt) override {
    std::vector<jsi::PropNameID> names;
    names.reserve(methods_.size() + constants_.size() + jsOverrides_.size());
    for (const auto& kv : constants_) {
      names.push_back(jsi::PropNameID::forUtf8(rt, kv.first));
    }
    for (const auto& kv : methods_) {
      if (constants_.find(kv.first) == constants_.end()) {
        names.push_back(jsi::PropNameID::forUtf8(rt, kv.first));
      }
    }
    for (const auto& kv : jsOverrides_) {
      if (methods_.find(kv.first) == methods_.end() &&
          constants_.find(kv.first) == constants_.end()) {
        names.push_back(jsi::PropNameID::forUtf8(rt, kv.first));
      }
    }
    return names;
  }

 protected:
  HostState& state_;
  std::string name_;
  ModuleStatus status_ = ModuleStatus::Implemented;
  std::unordered_map<std::string, MethodHandler> methods_;
  std::unordered_map<std::string, ConstantBuilder> constants_;
  std::unordered_map<std::string, std::shared_ptr<jsi::Value>> jsOverrides_;
};

} // namespace openpeach
