#include "fabric_ui_manager.h"

#include <memory>
#include <sstream>

namespace openpeach {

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
  if (k == "length") return jsi::Value(static_cast<int>(childHandles.size()));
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
          std::string propsStr = count > 3 ? jsValueSummary(rt, args[3]) : "{}";
          int handle = st->nextShadowNodeHandle++;
          st->activeShadowNodes.insert(handle);
          std::ostringstream oss;
          oss << "tag=" << reactTag << ", view=\"" << viewName << "\", root=" << rootTag << ", props=" << propsStr;
          st->logUi("Fabric", "createNode", oss.str());
          return jsi::Object::createFromHostObject(
              rt, std::make_shared<ShadowNodeHostObject>(handle, reactTag, viewName, rootTag));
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
          if (count > 0 && args[0].isObject()) {
            auto obj = args[0].getObject(rt);
            if (obj.isHostObject<ShadowNodeHostObject>(rt)) {
              auto prev = obj.getHostObject<ShadowNodeHostObject>(rt);
              reactTag = prev->reactTag;
              rootTag = prev->rootTag;
              viewName = prev->viewName;
            }
          }
          return jsi::Object::createFromHostObject(
              rt, std::make_shared<ShadowNodeHostObject>(handle, reactTag, viewName, rootTag));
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

  if (method == "appendChild" || method == "appendChildToSet") {
    return jsi::Function::createFromHostFunction(
        rt, prop, 2,
        [st, method](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
          std::ostringstream oss;
          for (size_t i = 0; i < count; ++i) {
            if (i > 0) oss << ", ";
            oss << jsValueSummary(rt, args[i]);
          }
          st->logUi("Fabric", method, oss.str());
          if (method == "appendChildToSet" && count >= 2 && args[0].isObject() && args[1].isObject()) {
            auto setObj = args[0].getObject(rt);
            auto nodeObj = args[1].getObject(rt);
            if (setObj.isHostObject<ChildSetHostObject>(rt) && nodeObj.isHostObject<ShadowNodeHostObject>(rt)) {
              setObj.getHostObject<ChildSetHostObject>(rt)->childHandles.push_back(
                  nodeObj.getHostObject<ShadowNodeHostObject>(rt)->handle);
            }
          }
          return jsi::Value::undefined();
        });
  }

  if (method == "completeRoot" || method == "registerEventHandler" ||
      method == "dispatchCommand" || method == "sendAccessibilityEvent" ||
      method == "setNativeProps" || method == "measure" ||
      method == "measureInWindow" || method == "measureLayout") {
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

jsi::Object makeViewManagerConfig(jsi::Runtime& rt, const std::string& viewName) {
  jsi::Object cfg(rt);
  cfg.setProperty(rt, "uiViewClassName", jsi::String::createFromUtf8(rt, viewName));
  jsi::Object nativeProps(rt);
  const char* commonProps[] = {
      "style", "testID", "accessible", "accessibilityLabel", "accessibilityRole",
      "accessibilityState", "accessibilityHint", "nativeID", "pointerEvents",
      "onLayout", "collapsable", "removeClippedSubviews", "importantForAccessibility",
      "hitSlop", "needsOffscreenAlphaCompositing", "renderToHardwareTextureAndroid",
      "numberOfLines", "ellipsizeMode", "selectable", "allowFontScaling",
      "value", "defaultValue", "placeholder", "editable", "multiline", "secureTextEntry",
      "source", "src", "resizeMode", "tintColor", "horizontal", "pagingEnabled",
      "showsHorizontalScrollIndicator", "showsVerticalScrollIndicator", "scrollEnabled",
      "contentInset", "contentOffset", "overScrollMode", "bounces"
  };
  for (const char* p : commonProps) {
    nativeProps.setProperty(rt, p, true);
  }
  cfg.setProperty(rt, "NativeProps", std::move(nativeProps));
  cfg.setProperty(rt, "Constants", jsi::Object(rt));
  cfg.setProperty(rt, "Commands", jsi::Object(rt));
  cfg.setProperty(rt, "directEventTypes", jsi::Object(rt));
  cfg.setProperty(rt, "bubblingEventTypes", jsi::Object(rt));
  return cfg;
}

} // namespace openpeach
