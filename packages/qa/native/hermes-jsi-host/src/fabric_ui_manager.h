#pragma once

#include "host_state.h"

#include <memory>
#include <string>
#include <vector>

namespace openpeach {

class ShadowNodeHostObject : public jsi::HostObject {
 public:
  int handle;
  int reactTag;
  std::string viewName;
  int rootTag;
  std::string propsJson;
  std::vector<std::shared_ptr<ShadowNodeHostObject>> children;
  std::shared_ptr<jsi::Value> eventTarget;
  bool hasOnLayout = false;
  bool hasOnInsetsChange = false;

  ShadowNodeHostObject(int h, int tag, std::string name, int root, std::string props = "{}")
      : handle(h), reactTag(tag), viewName(std::move(name)), rootTag(root), propsJson(std::move(props)) {}

  jsi::Value get(jsi::Runtime& rt, const jsi::PropNameID& prop) override;
};

class ChildSetHostObject : public jsi::HostObject {
 public:
  std::vector<int> childHandles;
  std::vector<std::shared_ptr<ShadowNodeHostObject>> children;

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
jsi::Object makeDefaultEventTypes(jsi::Runtime& rt);
bool dispatchPendingFabricEvents(jsi::Runtime& rt, HostState& state);
void runInteractionScript(jsi::Runtime& rt, HostState& state, const std::string& scriptPath);
std::string serializeCommittedTreeJson(const HostState& state, int rootTag = 1);
size_t countCommittedTreeNodes(const HostState& state, int rootTag = 1);
bool computeShadowNodeWindowFrame(const HostState& state,
                                  int targetTag,
                                  double& outX,
                                  double& outY,
                                  double& outW,
                                  double& outH);
void clearShadowTreeHandles(HostState& state);

} // namespace openpeach
