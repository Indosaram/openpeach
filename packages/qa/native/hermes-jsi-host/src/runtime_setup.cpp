#include "runtime_setup.h"
#include "embedded_js_gen.h"
#include "fabric_ui_manager.h"

#include <algorithm>
#include <filesystem>
#include <iostream>
#include <memory>
#include <sstream>

namespace openpeach {

void installReactNativeGlobals(jsi::Runtime& rt, HostState& state, NativeModuleRegistry& registry) {
  jsi::Object global = rt.global();

  global.setProperty(rt, "global", global);
  global.setProperty(rt, "self", global);
  global.setProperty(rt, "__DEV__", false);

  // nativeLoggingHook(message, logLevel)
  global.setProperty(
      rt,
      "nativeLoggingHook",
      jsi::Function::createFromHostFunction(
          rt,
          jsi::PropNameID::forAscii(rt, "nativeLoggingHook"),
          2,
          [&state](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            std::string msg = count > 0 ? jsValueSummary(rt, args[0]) : "";
            int level = count > 1 && args[1].isNumber() ? static_cast<int>(args[1].getNumber()) : 0;
            std::string line = "[level=" + std::to_string(level) + "] " + msg;
            state.jsLogs.push_back(line);
            std::cerr << "[JS] " << line << "\n";
            return jsi::Value::undefined();
          }));

  // performance.now() & nativePerformanceNow()
  auto perfNow = [&state](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    return jsi::Value(state.nowMs());
  };
  global.setProperty(
      rt,
      "nativePerformanceNow",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "nativePerformanceNow"), 0, perfNow));

  jsi::Object perf(rt);
  perf.setProperty(
      rt,
      "now",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "now"), 0, perfNow));
  global.setProperty(rt, "performance", std::move(perf));

  // Timers: setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame, cancelAnimationFrame
  auto scheduleTimer = [&state](jsi::Runtime& rt, const jsi::Value* args, size_t count, bool interval, double defaultDelay) -> jsi::Value {
    if (count < 1 || !args[0].isObject() || !args[0].getObject(rt).isFunction(rt)) {
      return jsi::Value(0);
    }
    double delay = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : defaultDelay;
    if (delay < 0) delay = 0;
    int id = state.nextTimerId++;
    TimerEntry entry;
    entry.id = id;
    entry.interval = interval;
    entry.delayMs = delay;
    entry.dueMs = state.nowMs() + delay;
    entry.callback = std::make_shared<jsi::Function>(args[0].getObject(rt).asFunction(rt));
    state.timers.push_back(std::move(entry));
    return jsi::Value(id);
  };

  auto cancelTimer = [&state](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
    if (count >= 1 && args[0].isNumber()) {
      int id = static_cast<int>(args[0].getNumber());
      for (auto& t : state.timers) {
        if (t.id == id && !t.rnTimingModule) t.cancelled = true;
      }
    }
    return jsi::Value::undefined();
  };

  global.setProperty(
      rt, "setTimeout",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "setTimeout"), 2,
          [scheduleTimer](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
            return scheduleTimer(rt, args, count, false, 0.0);
          }));
  global.setProperty(
      rt, "clearTimeout",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "clearTimeout"), 1, cancelTimer));
  global.setProperty(
      rt, "setInterval",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "setInterval"), 2,
          [scheduleTimer](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
            return scheduleTimer(rt, args, count, true, 16.0);
          }));
  global.setProperty(
      rt, "clearInterval",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "clearInterval"), 1, cancelTimer));
  global.setProperty(
      rt, "requestAnimationFrame",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "requestAnimationFrame"), 1,
          [scheduleTimer](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
            return scheduleTimer(rt, args, count, false, 16.0);
          }));
  global.setProperty(
      rt, "cancelAnimationFrame",
      jsi::Function::createFromHostFunction(
          rt, jsi::PropNameID::forAscii(rt, "cancelAnimationFrame"), 1, cancelTimer));

  // nativeFlushQueueImmediate(queue)
  global.setProperty(
      rt,
      "nativeFlushQueueImmediate",
      jsi::Function::createFromHostFunction(
          rt,
          jsi::PropNameID::forAscii(rt, "nativeFlushQueueImmediate"),
          1,
          [&state](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            std::string summary = count > 0 ? jsValueSummary(rt, args[0]) : "[]";
            state.logModule("flushQueue", "BatchedBridge", "nativeFlushQueueImmediate", true, summary);
            return jsi::Value::undefined();
          }));

  // nativeCallSyncHook(moduleID, methodID, args)
  global.setProperty(
      rt,
      "nativeCallSyncHook",
      jsi::Function::createFromHostFunction(
          rt,
          jsi::PropNameID::forAscii(rt, "nativeCallSyncHook"),
          3,
          [&state](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            std::ostringstream oss;
            for (size_t i = 0; i < count; ++i) {
              if (i > 0) oss << ", ";
              oss << jsValueSummary(rt, args[i]);
            }
            state.logModule("syncHook", "BatchedBridge", "nativeCallSyncHook", false, oss.str());
            return jsi::Value::null();
          }));

  // __fbBatchedBridgeConfig
  global.setProperty(rt, "__fbBatchedBridgeConfig", registry.buildBatchedBridgeConfig(rt));

  // nativeModuleProxy
  global.setProperty(
      rt,
      "nativeModuleProxy",
      jsi::Object::createFromHostObject(
          rt, std::make_shared<NativeModuleProxyHostObject>(state, registry)));

  // __turboModuleProxy(name)
  global.setProperty(
      rt,
      "__turboModuleProxy",
      jsi::Function::createFromHostFunction(
          rt,
          jsi::PropNameID::forAscii(rt, "__turboModuleProxy"),
          1,
          [&state, &registry](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 1 || !args[0].isString()) {
              state.logModule("turbo", "<non-string>", "", false, "returning null");
              return jsi::Value::null();
            }
            std::string name = args[0].getString(rt).utf8(rt);
            auto mod = registry.get(name);
            if (mod) {
              if (mod->isUnavailable()) {
                state.logUnavailableModule("turbo", name, "[UNAVAILABLE]");
              } else {
                if (mod->isPartial()) state.partialModulesHit.insert(name);
                state.logModule("turbo", name, "", true, mod->isPartial() ? "[PARTIAL]" : "");
              }
              return jsi::Object::createFromHostObject(rt, mod);
            }
            std::string absentReason;
            if (registry.isAbsentUnavailable(name, &absentReason)) {
              state.logUnavailableModule("turbo", name, absentReason.empty() ? "[UNAVAILABLE -> null]" : absentReason);
              return jsi::Value::null();
            }
            state.logModule("turbo", name, "", false, "returning null");
            return jsi::Value::null();
          }));

  // nativeFabricUIManager
  global.setProperty(
      rt,
      "nativeFabricUIManager",
      jsi::Object::createFromHostObject(
          rt, std::make_shared<FabricUIManagerHostObject>(state)));

  // globalThis.expo (expo-modules-core@57.0.18 JSI host object + JS base classes)
  jsi::Object expoObj(rt);
  expoObj.setProperty(
      rt,
      "modules",
      jsi::Object::createFromHostObject(
          rt, std::make_shared<NativeModuleProxyHostObject>(state, registry, "expo", true)));
  {
    jsi::Object ver(rt);
    ver.setProperty(rt, "version", jsi::String::createFromUtf8(rt, "57.0.18"));
    ver.setProperty(rt, "major", 57);
    ver.setProperty(rt, "minor", 0);
    ver.setProperty(rt, "patch", 18);
    expoObj.setProperty(rt, "expoModulesCoreVersion", std::move(ver));
  }
  std::error_code tmpEc;
  auto defaultTmp = std::filesystem::temp_directory_path(tmpEc);
  expoObj.setProperty(
      rt,
      "cacheDir",
      jsi::String::createFromUtf8(
          rt,
          state.config.storageDir.empty()
              ? (defaultTmp / "openpeach-cache").string()
              : (std::filesystem::path(state.config.storageDir) / "cache").string()));
  expoObj.setProperty(
      rt,
      "documentsDir",
      jsi::String::createFromUtf8(
          rt,
          state.config.storageDir.empty()
              ? (defaultTmp / "openpeach-docs").string()
              : (std::filesystem::path(state.config.storageDir) / "docs").string()));
  expoObj.setProperty(
      rt,
      "getViewConfig",
      jsi::Function::createFromHostFunction(
          rt,
          jsi::PropNameID::forAscii(rt, "getViewConfig"),
          2,
          [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
            jsi::Object cfg(rt);
            cfg.setProperty(rt, "validAttributes", jsi::Object(rt));
            cfg.setProperty(rt, "directEventTypes", jsi::Object(rt));
            return jsi::Value(rt, cfg);
          }));
  global.setProperty(rt, "expo", std::move(expoObj));

  // Install real EventEmitter, SharedObject, SharedRef, NativeModule classes on globalThis.expo
  jsi::Value factoryVal = rt.evaluateJavaScript(
      std::make_shared<jsi::StringBuffer>(embedded_js::k_expo_bootstrap),
      "openpeach://expo_bootstrap.js");
  if (factoryVal.isObject() && factoryVal.asObject(rt).isFunction(rt)) {
    factoryVal.asObject(rt).asFunction(rt).call(
        rt,
        global.getProperty(rt, "expo"),
        state.makeJsRecordCallFn(rt));
  }
}

void drainTimers(jsi::Runtime& rt, HostState& state, int maxTicks) {
  auto flushDeviceEvents = [&rt, &state]() -> bool {
    std::vector<PendingDeviceEvent> events;
    {
      std::lock_guard<std::mutex> lk(state.asyncEventMutex);
      events.swap(state.pendingDeviceEvents);
    }
    if (events.empty()) return false;
    jsi::Object jsonObj = rt.global().getPropertyAsObject(rt, "JSON");
    jsi::Function parseFn = jsonObj.getPropertyAsFunction(rt, "parse");
    jsi::Value bridgeVal = rt.global().getProperty(rt, "__fbBatchedBridge");
    bool hasBridge = bridgeVal.isObject() && bridgeVal.getObject(rt).hasProperty(rt, "callFunctionReturnFlushedQueue");
    for (const auto& ev : events) {
      try {
        jsi::Value parsed = parseFn.callWithThis(
            rt, jsonObj, jsi::String::createFromUtf8(rt, ev.argsJson));
        if (ev.eventName == "__openpeachExpoFetchDone") {
          jsi::Value cbVal = rt.global().getProperty(rt, "__openpeachOnExpoFetchDone");
          if (cbVal.isObject() && cbVal.asObject(rt).isFunction(rt)) {
            cbVal.asObject(rt).asFunction(rt).call(rt, std::move(parsed));
          }
          rt.drainMicrotasks();
          continue;
        }
        if (ev.eventName == "__openpeachImagePrefetchDone") {
          jsi::Value cbVal = rt.global().getProperty(rt, "__openpeachOnImagePrefetchDone");
          if (cbVal.isObject() && cbVal.asObject(rt).isFunction(rt)) {
            cbVal.asObject(rt).asFunction(rt).call(rt, std::move(parsed));
          }
          rt.drainMicrotasks();
          continue;
        }
        if (!hasBridge) continue;
        jsi::Object bridge = bridgeVal.getObject(rt);
        jsi::Function callFn = bridge.getPropertyAsFunction(rt, "callFunctionReturnFlushedQueue");
        jsi::Array emitArgs(rt, 2);
        emitArgs.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, ev.eventName));
        emitArgs.setValueAtIndex(rt, 1, std::move(parsed));
        callFn.callWithThis(
            rt,
            bridge,
            jsi::String::createFromUtf8(rt, "RCTDeviceEventEmitter"),
            jsi::String::createFromUtf8(rt, "emit"),
            std::move(emitArgs));
      } catch (const jsi::JSError& e) {
        std::string msg = std::string("DeviceEventEmitter(") + ev.eventName + ") error: " + e.getMessage();
        state.exceptions.push_back(msg);
        std::cerr << "[DeviceEventError] " << msg << "\n";
      }
      rt.drainMicrotasks();
    }
    return true;
  };

  auto flushImmediates = [&rt, &state]() -> bool {
    size_t prevUi = state.uiCalls.size();
    size_t prevMods = state.moduleLogs.size();
    size_t prevTimers = state.timers.size();
    size_t prevEvents = state.pendingFabricEvents.size();
    try {
      jsi::Value bridgeVal = rt.global().getProperty(rt, "__fbBatchedBridge");
      if (bridgeVal.isObject()) {
        jsi::Object bridge = bridgeVal.getObject(rt);
        if (bridge.hasProperty(rt, "flushedQueue")) {
          jsi::Value fn = bridge.getProperty(rt, "flushedQueue");
          if (fn.isObject() && fn.getObject(rt).isFunction(rt)) {
            fn.getObject(rt).asFunction(rt).callWithThis(rt, bridge);
          }
        }
      }
    } catch (const jsi::JSError& e) {
      std::string msg = std::string("JSTimers.callImmediates error: ") + e.getMessage();
      state.exceptions.push_back(msg);
      std::cerr << "[ImmediateError] " << msg << "\n";
    }
    rt.drainMicrotasks();
    return state.uiCalls.size() != prevUi ||
           state.moduleLogs.size() != prevMods ||
           state.timers.size() != prevTimers ||
           state.pendingFabricEvents.size() != prevEvents;
  };

  int netWaitLoops = 0;
  for (int tick = 0; tick < maxTicks; ++tick) {
    rt.drainMicrotasks();
    if (state.hasFatalRunAppException) break;

    if (flushDeviceEvents()) {
      if (state.hasFatalRunAppException) break;
      continue;
    }

    if (flushImmediates()) {
      if (state.hasFatalRunAppException) break;
      continue;
    }

    if (dispatchPendingFabricEvents(rt, state)) {
      rt.drainMicrotasks();
      if (state.hasFatalRunAppException) break;
      continue;
    }

    int bestIdx = -1;
    double bestDue = 1e30;
    for (size_t i = 0; i < state.timers.size(); ++i) {
      const auto& t = state.timers[i];
      if (!t.cancelled && t.dueMs < bestDue) {
        bestDue = t.dueMs;
        bestIdx = static_cast<int>(i);
      }
    }
    const double now = state.nowMs();
    if (state.activeNetworkOps.load() > 0 &&
        (bestIdx < 0 || state.timers[bestIdx].dueMs > now) &&
        netWaitLoops < 300) {
      double waitDouble = (bestIdx >= 0) ? std::min(50.0, state.timers[bestIdx].dueMs - now) : 50.0;
      long waitMs = std::max(1L, static_cast<long>(std::ceil(waitDouble)));
      std::unique_lock<std::mutex> lk(state.asyncEventMutex);
      state.asyncEventCv.wait_for(lk, std::chrono::milliseconds(waitMs), [&]() {
        return !state.pendingDeviceEvents.empty() || state.activeNetworkOps.load() == 0;
      });
      ++netWaitLoops;
      --tick;
      continue;
    }
    if (state.openWebSockets.load() > 0 && (bestIdx < 0 || state.timers[bestIdx].dueMs > now)) {
      break;
    }
    if (bestIdx < 0 || state.timers[bestIdx].dueMs - now > 5000.0) {
      break;
    }

    TimerEntry entry = state.timers[bestIdx];
    if (entry.interval) {
      state.timers[bestIdx].dueMs = entry.dueMs + std::max(entry.delayMs, 16.0);
    } else {
      state.timers[bestIdx].cancelled = true;
    }

    if (entry.dueMs > state.nowMs()) {
      state.virtualNowMs += (entry.dueMs - state.nowMs());
    }

    try {
      if (entry.rnTimingModule) {
        jsi::Value bridgeVal = rt.global().getProperty(rt, "__fbBatchedBridge");
        if (bridgeVal.isObject()) {
          jsi::Object bridge = bridgeVal.getObject(rt);
          jsi::Value callFn = bridge.getProperty(rt, "callFunctionReturnFlushedQueue");
          if (callFn.isObject() && callFn.getObject(rt).isFunction(rt)) {
            jsi::Array ids(rt, 1);
            ids.setValueAtIndex(rt, 0, jsi::Value(entry.id));
            jsi::Array callArgs(rt, 1);
            callArgs.setValueAtIndex(rt, 0, std::move(ids));
            callFn.getObject(rt).asFunction(rt).callWithThis(
                rt,
                bridge,
                jsi::String::createFromUtf8(rt, "JSTimers"),
                jsi::String::createFromUtf8(rt, "callTimers"),
                std::move(callArgs));
          }
        }
      } else if (entry.callback) {
        entry.callback->call(rt, jsi::Value(state.nowMs()));
      }
    } catch (const jsi::JSError& e) {
      std::string msg = std::string("Timer callback error: ") + e.getMessage();
      state.exceptions.push_back(msg);
      std::cerr << "[TimerError] " << msg << "\n";
    }
    rt.drainMicrotasks();
  }
}

jsi::Value findAppRegistry(jsi::Runtime& rt) {
  jsi::Object g = rt.global();
  if (g.hasProperty(rt, "AppRegistry")) {
    jsi::Value v = g.getProperty(rt, "AppRegistry");
    if (v.isObject()) return v;
  }
  if (g.hasProperty(rt, "__fbBatchedBridge")) {
    jsi::Value b = g.getProperty(rt, "__fbBatchedBridge");
    if (b.isObject()) {
      jsi::Object bridge = b.getObject(rt);
      if (bridge.hasProperty(rt, "getCallableModule")) {
        jsi::Value fn = bridge.getProperty(rt, "getCallableModule");
        if (fn.isObject() && fn.getObject(rt).isFunction(rt)) {
          jsi::Value ar = fn.getObject(rt).asFunction(rt).callWithThis(
              rt, bridge, jsi::String::createFromUtf8(rt, "AppRegistry"));
          if (ar.isObject()) return ar;
        }
      }
    }
  }
  return jsi::Value::undefined();
}

} // namespace openpeach
