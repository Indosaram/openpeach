#pragma once

#include "host_state.h"
#include "logged_module.h"

#include <memory>
#include <string>
#include <unordered_map>
#include <vector>

namespace openpeach {

class NativeModuleRegistry {
 public:
  explicit NativeModuleRegistry(HostState& state);

  std::shared_ptr<LoggedModuleHostObject> get(const std::string& name) const {
    auto it = modules_.find(name);
    if (it != modules_.end()) return it->second;
    return nullptr;
  }

  void registerModule(const std::string& name, std::shared_ptr<LoggedModuleHostObject> mod) {
    if (modules_.find(name) == modules_.end()) {
      moduleOrder_.push_back(name);
    }
    modules_[name] = std::move(mod);
  }

  jsi::Object buildBatchedBridgeConfig(jsi::Runtime& rt) const {
    jsi::Object cfg(rt);
    jsi::Array remoteModules(rt, moduleOrder_.size());
    for (size_t i = 0; i < moduleOrder_.size(); ++i) {
      // RN remoteModuleConfig entry: [moduleName, constants, methods, promiseMethods, syncMethods]
      jsi::Array entry(rt, 5);
      entry.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, moduleOrder_[i]));
      entry.setValueAtIndex(rt, 1, jsi::Value::null());
      entry.setValueAtIndex(rt, 2, jsi::Array(rt, 0));
      entry.setValueAtIndex(rt, 3, jsi::Array(rt, 0));
      entry.setValueAtIndex(rt, 4, jsi::Array(rt, 0));
      remoteModules.setValueAtIndex(rt, i, std::move(entry));
    }
    cfg.setProperty(rt, "remoteModuleConfig", std::move(remoteModules));
    return cfg;
  }

 private:
  void registerCoreModules();
  void registerThirdPartyModules();

  HostState& state_;
  std::vector<std::string> moduleOrder_;
  std::unordered_map<std::string, std::shared_ptr<LoggedModuleHostObject>> modules_;
};

class NativeModuleProxyHostObject : public jsi::HostObject {
 public:
  NativeModuleProxyHostObject(HostState& state,
                              NativeModuleRegistry& registry,
                              std::string kind = "legacy",
                              bool returnUndefined = false)
      : state_(state),
        registry_(registry),
        kind_(std::move(kind)),
        returnUndefined_(returnUndefined) {}

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override {
    std::string name = prop.utf8(rt);
    auto mod = registry_.get(name);
    if (mod) {
      if (mod->isPartial()) state_.partialModulesHit.insert(name);
      state_.logModule(kind_, name, "", true, mod->isPartial() ? "[PARTIAL]" : "");
      return jsi::Object::createFromHostObject(rt, mod);
    }
    state_.logModule(kind_, name, "", false, returnUndefined_ ? "returning undefined" : "returning null");
    return returnUndefined_ ? jsi::Value::undefined() : jsi::Value::null();
  }

 private:
  HostState& state_;
  NativeModuleRegistry& registry_;
  std::string kind_;
  bool returnUndefined_;
};

} // namespace openpeach
