#pragma once

#include "host_state.h"

#include <string>
#include <vector>

namespace openpeach {

class ShadowNodeHostObject : public jsi::HostObject {
 public:
  int handle;
  int reactTag;
  std::string viewName;
  int rootTag;

  ShadowNodeHostObject(int h, int tag, std::string name, int root)
      : handle(h), reactTag(tag), viewName(std::move(name)), rootTag(root) {}

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override;
};

class ChildSetHostObject : public jsi::HostObject {
 public:
  std::vector<int> childHandles;

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override;
};

class FabricUIManagerHostObject : public jsi::HostObject {
 public:
  explicit FabricUIManagerHostObject(HostState& state) : state_(state) {}

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override;

 private:
  HostState& state_;
};

jsi::Object makeViewManagerConfig(jsi::Runtime& rt, const std::string& viewName);

} // namespace openpeach
