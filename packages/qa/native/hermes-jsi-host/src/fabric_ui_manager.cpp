#include "fabric_ui_manager.h"
#include "runtime_setup.h"

#include <chrono>
#include <fstream>
#include <iostream>
#include <memory>
#include <sstream>
#include <unordered_set>

namespace openpeach {

namespace {

void inspectEventProps(jsi::Runtime& rt, const jsi::Value& propsVal, ShadowNodeHostObject& node) {
  if (!propsVal.isObject()) return;
  jsi::Object obj = propsVal.getObject(rt);
  if (obj.hasProperty(rt, "onLayout")) {
    jsi::Value v = obj.getProperty(rt, "onLayout");
    if (!v.isUndefined() && !v.isNull() && (!v.isBool() || v.getBool())) {
      node.hasOnLayout = true;
    }
  }
  if (obj.hasProperty(rt, "onInsetsChange")) {
    jsi::Value v = obj.getProperty(rt, "onInsetsChange");
    if (!v.isUndefined() && !v.isNull() && (!v.isBool() || v.getBool())) {
      node.hasOnInsetsChange = true;
    }
  }
}

void queueEventsForSubtree(const std::shared_ptr<ShadowNodeHostObject>& node, HostState& state) {
  if (!node) return;
  if (node->eventTarget) {
    if (node->viewName == "RNCSafeAreaProvider" &&
        state.dispatchedInsetsTags.insert(node->reactTag).second) {
      PendingFabricEvent ev;
      ev.reactTag = node->reactTag;
      ev.eventName = "topInsetsChange";
      ev.eventTarget = node->eventTarget;
      ev.payloadKind = "insets";
      ev.x = 0.0;
      ev.y = 0.0;
      ev.width = state.config.width;
      ev.height = state.config.height;
      state.pendingFabricEvents.push_back(std::move(ev));
    }
    if (node->hasOnLayout && state.dispatchedLayoutTags.insert(node->reactTag).second) {
      PendingFabricEvent ev;
      ev.reactTag = node->reactTag;
      ev.eventName = "topLayout";
      ev.eventTarget = node->eventTarget;
      ev.payloadKind = "layout";
      ev.x = 0.0;
      ev.y = 0.0;
      ev.width = state.config.width;
      ev.height = state.config.height;
      state.pendingFabricEvents.push_back(std::move(ev));
    }
  }
  for (const auto& child : node->children) {
    queueEventsForSubtree(child, state);
  }
}

void clearNodeHandles(const std::shared_ptr<ShadowNodeHostObject>& node,
                      std::unordered_set<const ShadowNodeHostObject*>& visited) {
  if (!node || !visited.insert(node.get()).second) return;
  node->eventTarget.reset();
  for (const auto& c : node->children) {
    clearNodeHandles(c, visited);
  }
}

void serializeNodeJson(const std::shared_ptr<ShadowNodeHostObject>& node,
                       std::ostringstream& oss,
                       int indent) {
  if (!node) {
    oss << "null";
    return;
  }
  std::string pad(static_cast<size_t>(indent), ' ');
  oss << pad << "{\n";
  oss << pad << "  \"reactTag\": " << node->reactTag << ",\n";
  oss << pad << "  \"viewName\": \"" << jsonEscape(node->viewName) << "\",\n";
  oss << pad << "  \"rootTag\": " << node->rootTag << ",\n";
  oss << pad << "  \"props\": " << (node->propsJson.empty() ? "{}" : node->propsJson) << ",\n";
  oss << pad << "  \"children\": [";
  if (!node->children.empty()) {
    oss << "\n";
    for (size_t i = 0; i < node->children.size(); ++i) {
      serializeNodeJson(node->children[i], oss, indent + 4);
      if (i + 1 < node->children.size()) oss << ",";
      oss << "\n";
    }
    oss << pad << "  ]";
  } else {
    oss << "]";
  }
  oss << "\n" << pad << "}";
}

size_t countNodeSubtree(const std::shared_ptr<ShadowNodeHostObject>& node) {
  if (!node) return 0;
  size_t total = 1;
  for (const auto& c : node->children) {
    total += countNodeSubtree(c);
  }
  return total;
}

jsi::Object buildDirectEventTypes(jsi::Runtime& rt) {
  jsi::Object direct(rt);
  const std::pair<const char*, const char*> events[] = {
      {"topLayout", "onLayout"},
      {"topInsetsChange", "onInsetsChange"},
      {"topContentSizeChange", "onContentSizeChange"},
      {"topScroll", "onScroll"},
      {"topScrollBeginDrag", "onScrollBeginDrag"},
      {"topScrollEndDrag", "onScrollEndDrag"},
      {"topMomentumScrollBegin", "onMomentumScrollBegin"},
      {"topMomentumScrollEnd", "onMomentumScrollEnd"},
      {"topLoad", "onLoad"},
      {"topLoadStart", "onLoadStart"},
      {"topLoadEnd", "onLoadEnd"},
      {"topError", "onError"},
      {"topAppear", "onAppear"},
      {"topDisappear", "onDisappear"},
      {"topWillAppear", "onWillAppear"},
      {"topWillDisappear", "onWillDisappear"},
      {"topFinishTransitioning", "onFinishTransitioning"},
      {"topHeaderHeightChange", "onHeaderHeightChange"},
      {"topHeaderBackButtonClicked", "onHeaderBackButtonClicked"},
      {"topNativeDismissCancelled", "onNativeDismissCancelled"},
      {"topTransitionProgress", "onTransitionProgress"},
      {"topSheetDetentChanged", "onSheetDetentChanged"},
      {"topChange", "onChange"},
      {"topChangeText", "onChangeText"},
      {"topFocus", "onFocus"},
      {"topBlur", "onBlur"},
      {"topSubmitEditing", "onSubmitEditing"},
      {"topEndEditing", "onEndEditing"},
      {"topKeyPress", "onKeyPress"},
      {"topSelectionChange", "onSelectionChange"},
      {"topRefresh", "onRefresh"},
      {"topRequestClose", "onRequestClose"},
      {"topShow", "onShow"},
      {"topDismiss", "onDismiss"},
      {"topGestureHandlerEvent", "onGestureHandlerEvent"},
      {"topGestureHandlerStateChange", "onGestureHandlerStateChange"},
  };
  for (const auto& kv : events) {
    jsi::Object entry(rt);
    entry.setProperty(rt, "registrationName", jsi::String::createFromUtf8(rt, kv.second));
    direct.setProperty(rt, kv.first, std::move(entry));
  }
  return direct;
}

jsi::Object buildBubblingEventTypes(jsi::Runtime& rt) {
  jsi::Object bubbling(rt);
  const std::pair<const char*, std::pair<const char*, const char*>> events[] = {
      {"topPress", {"onPress", "onPressCapture"}},
      {"topTouchStart", {"onTouchStart", "onTouchStartCapture"}},
      {"topTouchMove", {"onTouchMove", "onTouchMoveCapture"}},
      {"topTouchEnd", {"onTouchEnd", "onTouchEndCapture"}},
      {"topTouchCancel", {"onTouchCancel", "onTouchCancelCapture"}},
      {"topChange", {"onChange", "onChangeCapture"}},
      {"topSubmitEditing", {"onSubmitEditing", "onSubmitEditingCapture"}},
      {"topEndEditing", {"onEndEditing", "onEndEditingCapture"}},
      {"topFocus", {"onFocus", "onFocusCapture"}},
      {"topBlur", {"onBlur", "onBlurCapture"}},
  };
  for (const auto& kv : events) {
    jsi::Object phased(rt);
    phased.setProperty(rt, "bubbled", jsi::String::createFromUtf8(rt, kv.second.first));
    phased.setProperty(rt, "captured", jsi::String::createFromUtf8(rt, kv.second.second));
    jsi::Object entry(rt);
    entry.setProperty(rt, "phasedRegistrationNames", std::move(phased));
    bubbling.setProperty(rt, kv.first, std::move(entry));
  }
  return bubbling;
}

} // namespace

jsi::Value ShadowNodeHostObject::get(jsi::Runtime& rt, const jsi::PropNameID& prop) {
  std::string k = prop.utf8(rt);
  if (k == "__handle") return jsi::Value(handle);
  if (k == "__reactTag") return jsi::Value(reactTag);
  if (k == "__viewName") return jsi::String::createFromUtf8(rt, viewName);
  if (k == "__rootTag") return jsi::Value(rootTag);
  return jsi::Value::undefined();
}

jsi::Value ChildSetHostObject::get(jsi::Runtime& rt, const jsi::PropNameID& prop) {
  std::string k = prop.utf8(rt);
  if (k == "length") return jsi::Value(static_cast<int>(children.size()));
  return jsi::Value::undefined();
}

jsi::Value FabricUIManagerHostObject::get(jsi::Runtime& rt, const jsi::PropNameID& prop) {
  std::string method = prop.utf8(rt);
  HostState* st = &state_;

  if (method == "createNode") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 5,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          int reactTag = count > 0 && args[0].isNumber() ? static_cast<int>(args[0].getNumber()) : 0;
          std::string viewName = count > 1 && args[1].isString() ? args[1].getString(rt).utf8(rt) : "";
          int rootTag = count > 2 && args[2].isNumber() ? static_cast<int>(args[2].getNumber()) : 0;
          std::string propsSummary = count > 3 ? jsValueSummary(rt, args[3]) : "{}";
          std::string propsJson = count > 3 ? jsValueToJson(rt, args[3]) : "{}";
          int handle = st->nextShadowNodeHandle++;
          st->activeShadowNodes.insert(handle);
          auto node = std::make_shared<ShadowNodeHostObject>(handle, reactTag, viewName, rootTag, std::move(propsJson));
          if (count > 3) {
            inspectEventProps(rt, args[3], *node);
          }
          if (count > 4 && !args[4].isUndefined() && !args[4].isNull()) {
            node->eventTarget = std::make_shared<jsi::Value>(rt, args[4]);
          }
          std::ostringstream oss;
          oss << "tag=" << reactTag << ", view=\"" << viewName << "\", root=" << rootTag << ", props=" << propsSummary;
          st->logUi("Fabric", "createNode", oss.str());
          return jsi::Object::createFromHostObject(rt, std::move(node));
        });
  }

  if (method == "cloneNode" || method == "cloneNodeWithNewChildren" ||
      method == "cloneNodeWithNewProps" || method == "cloneNodeWithNewChildrenAndProps") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 3,
        [st, method](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", method, oss.str());
          int handle = st->nextShadowNodeHandle++;
          st->activeShadowNodes.insert(handle);
          int reactTag = 0, rootTag = 0;
          std::string viewName = "ClonedNode";
          std::string propsJson = "{}";
          std::shared_ptr<ShadowNodeHostObject> prev;
          if (count > 0 && args[0].isObject()) {
            auto obj = args[0].getObject(rt);
            if (obj.isHostObject<ShadowNodeHostObject>(rt)) {
              prev = obj.getHostObject<ShadowNodeHostObject>(rt);
              reactTag = prev->reactTag;
              rootTag = prev->rootTag;
              viewName = prev->viewName;
              propsJson = prev->propsJson;
            }
          }
          const bool replaceProps = (method == "cloneNodeWithNewProps" || method == "cloneNodeWithNewChildrenAndProps");
          const bool replaceChildren = (method == "cloneNodeWithNewChildren" || method == "cloneNodeWithNewChildrenAndProps");
          if (replaceProps && count > 1 && args[1].isObject()) {
            if (!propsJson.empty() && propsJson != "{}") {
              try {
                jsi::Object jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
                jsi::Value prevParsed = jsonObj.getPropertyAsFunction(rt, "parse")
                                            .callWithThis(rt, jsonObj, jsi::String::createFromUtf8(rt, propsJson));
                if (prevParsed.isObject()) {
                  jsi::Object merged = prevParsed.getObject(rt);
                  jsi::Object diffObj = args[1].getObject(rt);
                  jsi::Array keys = diffObj.getPropertyNames(rt);
                  size_t n = keys.size(rt);
                  for (size_t i = 0; i < n; ++i) {
                    jsi::String k = keys.getValueAtIndex(rt, i).getString(rt);
                    jsi::Value v = diffObj.getProperty(rt, k);
                    if (!v.isUndefined()) {
                      merged.setProperty(rt, k, std::move(v));
                    }
                  }
                  propsJson = jsValueToJson(rt, jsi::Value(rt, merged));
                } else {
                  propsJson = jsValueToJson(rt, args[1]);
                }
              } catch (...) {
                propsJson = jsValueToJson(rt, args[1]);
              }
            } else {
              propsJson = jsValueToJson(rt, args[1]);
            }
          }
          auto cloned = std::make_shared<ShadowNodeHostObject>(handle, reactTag, viewName, rootTag, std::move(propsJson));
          if (prev) {
            cloned->eventTarget = prev->eventTarget;
            cloned->hasOnLayout = prev->hasOnLayout;
            cloned->hasOnInsetsChange = prev->hasOnInsetsChange;
            if (!replaceChildren) {
              cloned->children = prev->children;
            }
          }
          if (replaceProps && count > 1) {
            inspectEventProps(rt, args[1], *cloned);
          }
          return jsi::Object::createFromHostObject(rt, std::move(cloned));
        });
  }

  if (method == "createChildSet") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 1,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::string summary = count > 0 ? jsValueSummary(rt, args[0]) : "";
          st->logUi("Fabric", "createChildSet", summary);
          return jsi::Object::createFromHostObject(rt, std::make_shared<ChildSetHostObject>());
        });
  }

  if (method == "appendChild") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", "appendChild", oss.str());
          if (count >= 2 && args[0].isObject() && args[1].isObject()) {
            auto parentObj = args[0].getObject(rt);
            auto childObj = args[1].getObject(rt);
            if (parentObj.isHostObject<ShadowNodeHostObject>(rt) &&
                childObj.isHostObject<ShadowNodeHostObject>(rt)) {
              parentObj.getHostObject<ShadowNodeHostObject>(rt)->children.push_back(
                  childObj.getHostObject<ShadowNodeHostObject>(rt));
            }
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "appendChildToSet") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", "appendChildToSet", oss.str());
          if (count >= 2 && args[0].isObject() && args[1].isObject()) {
            auto setObj = args[0].getObject(rt);
            auto nodeObj = args[1].getObject(rt);
            if (setObj.isHostObject<ChildSetHostObject>(rt) &&
                nodeObj.isHostObject<ShadowNodeHostObject>(rt)) {
              auto set = setObj.getHostObject<ChildSetHostObject>(rt);
              auto node = nodeObj.getHostObject<ShadowNodeHostObject>(rt);
              set->childHandles.push_back(node->handle);
              set->children.push_back(std::move(node));
            }
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "completeRoot") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          int rootTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 1;
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", "completeRoot", oss.str());
          if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isHostObject<ChildSetHostObject>(rt)) {
            auto set = args[1].getObject(rt).getHostObject<ChildSetHostObject>(rt);
            st->committedRoots[rootTag] = set->children;
            ++st->committedRootCount;
            for (const auto& child : set->children) {
              queueEventsForSubtree(child, *st);
            }
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "registerEventHandler") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 1,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          st->logUi("Fabric", "registerEventHandler", count > 0 ? jsValueSummary(rt, args[0]) : "");
          if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
            st->fabricEventHandler = std::make_shared<jsi::Function>(args[0].getObject(rt).asFunction(rt));
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "measure" || method == "measureInWindow") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st, method](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          st->logUi("Fabric", method, count > 0 ? jsValueSummary(rt, args[0]) : "");
          if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
            int targetTag = -1;
            if (args[0].isNumber()) {
              targetTag = static_cast<int>(args[0].getNumber());
            } else if (args[0].isObject() && args[0].getObject(rt).isHostObject<ShadowNodeHostObject>(rt)) {
              targetTag = args[0].getObject(rt).getHostObject<ShadowNodeHostObject>(rt)->reactTag;
            }
            double fx = 0.0, fy = 0.0, fw = st->config.width, fh = st->config.height;
            if (targetTag >= 0) {
              computeShadowNodeWindowFrame(*st, targetTag, fx, fy, fw, fh);
            }
            auto cb = args[1].getObject(rt).asFunction(rt);
            if (method == "measure") {
              cb.call(rt, fx, fy, fw, fh, fx, fy);
            } else {
              cb.call(rt, fx, fy, fw, fh);
            }
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "measureLayout") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 4,
        [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          st->logUi("Fabric", "measureLayout", "");
          if (count >= 4 && args[3].isObject() && args[3].getObject(rt).isFunction(rt)) {
            args[3].getObject(rt).asFunction(rt).call(rt, 0.0, 0.0, st->config.width, st->config.height);
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "dispatchCommand" || method == "sendAccessibilityEvent" || method == "setNativeProps") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st, method](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", method, oss.str());
          return jsi::Value::undefined();
        });
  }

  if (method == "unstable_DiscreteEventPriority") return jsi::Value(1);
  if (method == "unstable_ContinuousEventPriority") return jsi::Value(4);
  if (method == "unstable_DefaultEventPriority") return jsi::Value(16);
  if (method == "unstable_IdleEventPriority") return jsi::Value(536870912);
  if (method == "unstable_getCurrentEventPriority") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 0,
        [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
          return jsi::Value(16);
        });
  }

  st->logUi("Fabric", "get:" + method, "unimplemented");
  return jsi::Value::undefined();
}

bool dispatchPendingFabricEvents(jsi::Runtime& rt, HostState& state) {
  if (!state.fabricEventHandler || state.pendingFabricEvents.empty()) {
    return false;
  }
  auto queue = std::move(state.pendingFabricEvents);
  state.pendingFabricEvents.clear();

  for (const auto& ev : queue) {
    if (!ev.eventTarget) continue;
    try {
      jsi::Object payload(rt);
      if (ev.payloadKind == "insets") {
        jsi::Object insets(rt);
        insets.setProperty(rt, "top", state.config.insetTop);
        insets.setProperty(rt, "right", state.config.insetRight);
        insets.setProperty(rt, "bottom", state.config.insetBottom);
        insets.setProperty(rt, "left", state.config.insetLeft);
        jsi::Object frame(rt);
        frame.setProperty(rt, "x", ev.x);
        frame.setProperty(rt, "y", ev.y);
        frame.setProperty(rt, "width", ev.width);
        frame.setProperty(rt, "height", ev.height);
        payload.setProperty(rt, "insets", std::move(insets));
        payload.setProperty(rt, "frame", std::move(frame));
      } else {
        jsi::Object layout(rt);
        layout.setProperty(rt, "x", ev.x);
        layout.setProperty(rt, "y", ev.y);
        layout.setProperty(rt, "width", ev.width);
        layout.setProperty(rt, "height", ev.height);
        payload.setProperty(rt, "layout", std::move(layout));
      }
      state.logUi("Fabric", "dispatchEvent",
                  "tag=" + std::to_string(ev.reactTag) + ", event=\"" + ev.eventName + "\"");
      ++state.dispatchedFabricEvents;
      state.fabricEventHandler->call(
          rt,
          jsi::Value(rt, *ev.eventTarget),
          jsi::String::createFromUtf8(rt, ev.eventName),
          std::move(payload));
      rt.drainMicrotasks();
    } catch (const jsi::JSError& e) {
      std::string msg = "Fabric event dispatch error (" + ev.eventName + "): " + e.getMessage();
      state.exceptions.push_back(msg);
      std::cerr << "[FabricEventError] " << msg << "\n";
    }
  }
  return true;
}

namespace {

std::shared_ptr<ShadowNodeHostObject> findNodeByTestIdRecursive(
    const std::shared_ptr<ShadowNodeHostObject>& node,
    const std::string& needle) {
  if (!node) return nullptr;
  if (node->propsJson.find(needle) != std::string::npos) return node;
  for (const auto& c : node->children) {
    auto found = findNodeByTestIdRecursive(c, needle);
    if (found) return found;
  }
  return nullptr;
}

std::shared_ptr<ShadowNodeHostObject> findNodeByTestId(const HostState& state, const std::string& testId) {
  auto it = state.committedRoots.find(1);
  if (it == state.committedRoots.end()) return nullptr;
  std::string needle = "\"testID\":\"" + jsonEscape(testId) + "\"";
  for (const auto& root : it->second) {
    auto found = findNodeByTestIdRecursive(root, needle);
    if (found) return found;
  }
  return nullptr;
}

bool treeContainsSubstringRecursive(const std::shared_ptr<ShadowNodeHostObject>& node, const std::string& needle) {
  if (!node) return false;
  if (node->propsJson.find(needle) != std::string::npos) return true;
  for (const auto& c : node->children) {
    if (treeContainsSubstringRecursive(c, needle)) return true;
  }
  return false;
}

bool treeContainsSubstring(const HostState& state, const std::string& needle) {
  auto it = state.committedRoots.find(1);
  if (it == state.committedRoots.end()) return false;
  for (const auto& root : it->second) {
    if (treeContainsSubstringRecursive(root, needle)) return true;
  }
  return false;
}

void dispatchFabricEventNow(jsi::Runtime& rt,
                            HostState& state,
                            const std::shared_ptr<ShadowNodeHostObject>& node,
                            const std::string& eventName,
                            jsi::Object payload) {
  if (!node || !node->eventTarget || !state.fabricEventHandler) return;
  try {
    state.logUi("Fabric", "dispatchEvent",
                "tag=" + std::to_string(node->reactTag) + ", event=\"" + eventName + "\"");
    ++state.dispatchedFabricEvents;
    state.fabricEventHandler->call(
        rt,
        jsi::Value(rt, *node->eventTarget),
        jsi::String::createFromUtf8(rt, eventName),
        std::move(payload));
    rt.drainMicrotasks();
  } catch (const jsi::JSError& e) {
    std::string msg = "Fabric interact event (" + eventName + ") error: " + e.getMessage();
    state.exceptions.push_back(msg);
    std::cerr << "[FabricInteractError] " << msg << "\n";
  }
}

} // namespace

void runInteractionScript(jsi::Runtime& rt, HostState& state, const std::string& scriptPath) {
  std::ifstream in(scriptPath);
  if (!in) {
    std::cerr << "[Interact] Cannot open script: " << scriptPath << "\n";
    return;
  }
  std::ostringstream ss;
  ss << in.rdbuf();
  std::string raw = ss.str();
  if (raw.empty()) return;

  jsi::Object jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
  jsi::Function parseFn = jsonObj.getPropertyAsFunction(rt, "parse");
  jsi::Value parsed = parseFn.callWithThis(rt, jsonObj, jsi::String::createFromUtf8(rt, raw));
  if (!parsed.isObject() || !parsed.getObject(rt).isArray(rt)) return;
  jsi::Array actions = parsed.getObject(rt).getArray(rt);
  size_t len = actions.size(rt);

  auto getStr = [&](const jsi::Object& o, const char* key) -> std::string {
    if (!o.hasProperty(rt, key)) return "";
    jsi::Value v = o.getProperty(rt, key);
    return v.isString() ? v.getString(rt).utf8(rt) : "";
  };
  auto getInt = [&](const jsi::Object& o, const char* key, int defVal) -> int {
    if (!o.hasProperty(rt, key)) return defVal;
    jsi::Value v = o.getProperty(rt, key);
    return v.isNumber() ? static_cast<int>(v.getNumber()) : defVal;
  };

  for (size_t i = 0; i < len; ++i) {
    jsi::Value item = actions.getValueAtIndex(rt, i);
    if (!item.isObject()) continue;
    jsi::Object act = item.getObject(rt);
    std::string type = getStr(act, "type");
    std::string testID = getStr(act, "testID");
    std::string text = getStr(act, "text");
    int waitMs = getInt(act, "waitMs", 5000);
    int maxTicks = getInt(act, "maxTicks", 128);
    std::string waitForText = getStr(act, "waitForText");
    std::string waitForAbsentText = getStr(act, "waitForAbsentText");

    if (type == "typeText") {
      auto node = findNodeByTestId(state, testID);
      if (node) {
        {
          jsi::Object p(rt);
          p.setProperty(rt, "target", node->reactTag);
          dispatchFabricEventNow(rt, state, node, "topFocus", std::move(p));
        }
        {
          jsi::Object p(rt);
          p.setProperty(rt, "target", node->reactTag);
          p.setProperty(rt, "text", jsi::String::createFromUtf8(rt, text));
          p.setProperty(rt, "eventCount", 1);
          dispatchFabricEventNow(rt, state, node, "topChange", std::move(p));
        }
        drainTimers(rt, state, maxTicks);
      }
    } else if (type == "submit") {
      auto node = findNodeByTestId(state, testID);
      if (node) {
        {
          jsi::Object p(rt);
          p.setProperty(rt, "target", node->reactTag);
          p.setProperty(rt, "text", jsi::String::createFromUtf8(rt, text));
          dispatchFabricEventNow(rt, state, node, "topSubmitEditing", std::move(p));
        }
        {
          jsi::Object p(rt);
          p.setProperty(rt, "target", node->reactTag);
          p.setProperty(rt, "text", jsi::String::createFromUtf8(rt, text));
          dispatchFabricEventNow(rt, state, node, "topEndEditing", std::move(p));
        }
        drainTimers(rt, state, maxTicks);
      }
    } else if (type == "tap") {
      auto node = findNodeByTestId(state, testID);
      if (node) {
        // Dispatch gesture handler state sequence if a handler is attached to this node,
        // unless a JS responder holds a blockNative lock via RNGestureHandlerModule.handleSetJSResponder.
        if (!state.jsResponderBlockNative) {
          for (const auto& kv : state.gestureHandlers) {
            if (kv.second.attachedView == node->reactTag) {
              int hTag = kv.second.handlerTag;
              const std::pair<int, int> transitions[] = {{0, 2}, {2, 4}, {4, 5}};
              for (const auto& tr : transitions) {
                jsi::Object p(rt);
                p.setProperty(rt, "handlerTag", hTag);
                p.setProperty(rt, "oldState", tr.first);
                p.setProperty(rt, "state", tr.second);
                p.setProperty(rt, "pointerInside", true);
                p.setProperty(rt, "numberOfPointers", 1);
                dispatchFabricEventNow(rt, state, node, "topGestureHandlerStateChange", std::move(p));
              }
            }
          }
        }
        // Also dispatch topPress for Pressable/Touchable/Button targets
        {
          jsi::Object p(rt);
          p.setProperty(rt, "target", node->reactTag);
          dispatchFabricEventNow(rt, state, node, "topPress", std::move(p));
        }
        drainTimers(rt, state, maxTicks);
      }
    } else if (type == "wait") {
      auto start = std::chrono::steady_clock::now();
      while (true) {
        drainTimers(rt, state, maxTicks);
        bool textOk = !waitForText.empty() && treeContainsSubstring(state, waitForText);
        bool absentOk = !waitForAbsentText.empty() && !treeContainsSubstring(state, waitForAbsentText);
        if (textOk || absentOk) break;
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::steady_clock::now() - start)
                           .count();
        if (elapsed >= waitMs) break;
        std::unique_lock<std::mutex> lk(state.asyncEventMutex);
        state.asyncEventCv.wait_for(lk, std::chrono::milliseconds(25), [&]() {
          return !state.pendingDeviceEvents.empty();
        });
      }
    }
  }
}

std::string serializeCommittedTreeJson(const HostState& state, int rootTag) {
  std::ostringstream oss;
  oss << "{\n";
  oss << "  \"rootTag\": " << rootTag << ",\n";
  oss << "  \"viewport\": { \"width\": " << state.config.width
      << ", \"height\": " << state.config.height
      << ", \"scale\": " << state.config.scale << " },\n";
  oss << "  \"committedRootCount\": " << state.committedRootCount << ",\n";
  oss << "  \"nodeCount\": " << countCommittedTreeNodes(state, rootTag) << ",\n";
  oss << "  \"children\": [";
  auto it = state.committedRoots.find(rootTag);
  if (it != state.committedRoots.end() && !it->second.empty()) {
    oss << "\n";
    for (size_t i = 0; i < it->second.size(); ++i) {
      serializeNodeJson(it->second[i], oss, 4);
      if (i + 1 < it->second.size()) oss << ",";
      oss << "\n";
    }
    oss << "  ]";
  } else {
    oss << "]";
  }
  oss << "\n}\n";
  return oss.str();
}

size_t countCommittedTreeNodes(const HostState& state, int rootTag) {
  auto it = state.committedRoots.find(rootTag);
  if (it == state.committedRoots.end()) return 0;
  size_t total = 0;
  for (const auto& c : it->second) {
    total += countNodeSubtree(c);
  }
  return total;
}

void clearShadowTreeHandles(HostState& state) {
  state.fabricEventHandler.reset();
  state.pendingFabricEvents.clear();
  std::unordered_set<const ShadowNodeHostObject*> visited;
  for (auto& kv : state.committedRoots) {
    for (auto& node : kv.second) {
      clearNodeHandles(node, visited);
    }
  }
  state.committedRoots.clear();
}

jsi::Object makeDefaultEventTypes(jsi::Runtime& rt) {
  jsi::Object ev(rt);
  ev.setProperty(rt, "bubblingEventTypes", buildBubblingEventTypes(rt));
  ev.setProperty(rt, "directEventTypes", buildDirectEventTypes(rt));
  return ev;
}

jsi::Object makeViewManagerConfig(jsi::Runtime& rt, const std::string& viewName) {
  jsi::Object cfg(rt);
  cfg.setProperty(rt, "uiViewClassName", jsi::String::createFromUtf8(rt, viewName));
  jsi::Object nativeProps(rt);
  const char* commonProps[] = {
      "style", "testID", "accessible", "accessibilityLabel", "accessibilityRole",
      "accessibilityState", "accessibilityHint", "nativeID", "pointerEvents",
      "onLayout", "onInsetsChange", "collapsable", "removeClippedSubviews",
      "importantForAccessibility", "hitSlop", "needsOffscreenAlphaCompositing",
      "renderToHardwareTextureAndroid", "numberOfLines", "ellipsizeMode",
      "selectable", "allowFontScaling", "text", "value", "defaultValue",
      "placeholder", "placeholderTextColor", "editable", "multiline", "secureTextEntry",
      "source", "src", "resizeMode", "tintColor", "horizontal", "pagingEnabled",
      "showsHorizontalScrollIndicator", "showsVerticalScrollIndicator", "scrollEnabled",
      "contentInset", "contentOffset", "overScrollMode", "bounces",
      "activityState", "stackPresentation", "stackAnimation", "gestureEnabled",
      "statusBarStyle", "statusBarHidden", "navigationBarColor", "mode", "edges",
      "hidden", "hideBackButton", "hideShadow", "backgroundColor", "color",
      "title", "titleColor", "titleFontFamily", "titleFontSize", "titleFontWeight",
      "backTitle", "backTitleVisible", "backTitleFontFamily", "backTitleFontSize",
      "backButtonDisplayMode", "backButtonInCustomView", "disableBackButtonMenu",
      "translucent", "topInsetEnabled", "consumeTopInset", "consumeLeftInset",
      "consumeRightInset", "consumeBottomInset", "legacyTopInsetBehavior",
      "direction", "largeTitle", "largeTitleColor", "largeTitleBackgroundColor",
      "largeTitleFontFamily", "largeTitleFontSize", "largeTitleFontWeight",
      "largeTitleHideShadow", "blurEffect", "headerLeftBarButtonItems",
      "headerRightBarButtonItems", "userInterfaceStyle", "type", "hidesSharedBackground"
  };
  for (const char* p : commonProps) {
    nativeProps.setProperty(rt, p, true);
  }
  cfg.setProperty(rt, "NativeProps", std::move(nativeProps));
  cfg.setProperty(rt, "Constants", jsi::Object(rt));
  cfg.setProperty(rt, "Commands", jsi::Object(rt));
  cfg.setProperty(rt, "directEventTypes", buildDirectEventTypes(rt));
  cfg.setProperty(rt, "bubblingEventTypes", buildBubblingEventTypes(rt));
  return cfg;
}

namespace {

bool extractJsonNumber(const std::string& json, const char* key, double& outVal) {
  std::string needle = std::string("\"") + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return false;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return false;
  ++pos;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
  if (pos >= json.size()) return false;
  char c = json[pos];
  if (c != '-' && (c < '0' || c > '9')) return false;
  char* endPtr = nullptr;
  double v = std::strtod(json.c_str() + pos, &endPtr);
  if (endPtr == json.c_str() + pos) return false;
  outVal = v;
  return true;
}

bool extractJsonString(const std::string& json, const char* key, std::string& outVal) {
  std::string needle = std::string("\"") + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return false;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return false;
  ++pos;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
  if (pos >= json.size() || json[pos] != '"') return false;
  ++pos;
  size_t end = json.find('"', pos);
  if (end == std::string::npos) return false;
  outVal = json.substr(pos, end - pos);
  return true;
}

double resolveEdge(const std::string& json, const char* exact, const char* axis, const char* all) {
  double v = 0.0;
  if (extractJsonNumber(json, exact, v)) return v;
  if (axis && extractJsonNumber(json, axis, v)) return v;
  if (all && extractJsonNumber(json, all, v)) return v;
  return 0.0;
}

bool findFrameInSubtree(const std::shared_ptr<ShadowNodeHostObject>& node,
                        int targetTag,
                        double x,
                        double y,
                        double availW,
                        double availH,
                        double& outX,
                        double& outY,
                        double& outW,
                        double& outH) {
  if (!node) return false;
  const std::string& pj = node->propsJson;
  double mt = resolveEdge(pj, "marginTop", "marginVertical", "margin");
  double mb = resolveEdge(pj, "marginBottom", "marginVertical", "margin");
  double ml = resolveEdge(pj, "marginLeft", "marginHorizontal", "margin");
  double mr = resolveEdge(pj, "marginRight", "marginHorizontal", "margin");
  double pt = resolveEdge(pj, "paddingTop", "paddingVertical", "padding");
  double pb = resolveEdge(pj, "paddingBottom", "paddingVertical", "padding");
  double pl = resolveEdge(pj, "paddingLeft", "paddingHorizontal", "padding");
  double pr = resolveEdge(pj, "paddingRight", "paddingHorizontal", "padding");

  double nodeX = x + ml;
  double nodeY = y + mt;
  std::string posStr;
  if (extractJsonString(pj, "position", posStr) && posStr == "absolute") {
    double t = 0.0, l = 0.0;
    if (extractJsonNumber(pj, "left", l)) nodeX = x + l + ml;
    if (extractJsonNumber(pj, "top", t)) nodeY = y + t + mt;
  }

  double w = std::max(0.0, availW - ml - mr);
  double h = std::max(0.0, availH - mt - mb);
  double explicitW = 0.0, explicitH = 0.0;
  if (extractJsonNumber(pj, "width", explicitW)) w = explicitW;
  if (extractJsonNumber(pj, "height", explicitH)) h = explicitH;

  if (node->reactTag == targetTag) {
    outX = nodeX;
    outY = nodeY;
    outW = w;
    outH = h;
    return true;
  }

  std::string dir;
  bool isRow = extractJsonString(pj, "flexDirection", dir) && dir == "row";
  double gap = 0.0;
  extractJsonNumber(pj, "gap", gap);

  double curX = nodeX + pl;
  double curY = nodeY + pt;
  double innerW = std::max(0.0, w - pl - pr);
  double innerH = std::max(0.0, h - pt - pb);

  for (size_t i = 0; i < node->children.size(); ++i) {
    const auto& ch = node->children[i];
    if (!ch) continue;
    std::string cPos;
    bool cAbs = extractJsonString(ch->propsJson, "position", cPos) && cPos == "absolute";
    double cx = cAbs ? nodeX : curX;
    double cy = cAbs ? nodeY : curY;
    double cw = cAbs ? w : (isRow ? std::max(0.0, nodeX + w - pr - curX) : innerW);
    double chAvail = cAbs ? h : (isRow ? innerH : std::max(0.0, nodeY + h - pb - curY));

    if (findFrameInSubtree(ch, targetTag, cx, cy, cw, chAvail, outX, outY, outW, outH)) {
      return true;
    }

    if (!cAbs) {
      double childW = 0.0, childH = 0.0;
      double cml = resolveEdge(ch->propsJson, "marginLeft", "marginHorizontal", "margin");
      double cmr = resolveEdge(ch->propsJson, "marginRight", "marginHorizontal", "margin");
      double cmt = resolveEdge(ch->propsJson, "marginTop", "marginVertical", "margin");
      double cmb = resolveEdge(ch->propsJson, "marginBottom", "marginVertical", "margin");
      if (isRow) {
        if (extractJsonNumber(ch->propsJson, "width", childW)) {
          curX += cml + childW + cmr + gap;
        }
      } else {
        if (extractJsonNumber(ch->propsJson, "height", childH)) {
          curY += cmt + childH + cmb + gap;
        }
      }
    }
  }
  return false;
}

} // namespace

bool computeShadowNodeWindowFrame(const HostState& state,
                                  int targetTag,
                                  double& outX,
                                  double& outY,
                                  double& outW,
                                  double& outH) {
  for (const auto& kv : state.committedRoots) {
    for (const auto& root : kv.second) {
      if (findFrameInSubtree(root, targetTag, 0.0, 0.0, state.config.width, state.config.height,
                             outX, outY, outW, outH)) {
        return true;
      }
    }
  }
  return false;
}

} // namespace openpeach
