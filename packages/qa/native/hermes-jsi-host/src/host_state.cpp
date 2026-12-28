#include "host_state.h"

#include <algorithm>
#include <cstdio>
#include <iostream>
#include <sstream>

namespace openpeach {

std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"':  out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string jsValueSummary(jsi::Runtime& rt, const jsi::Value& v, int depth) {
  if (depth > 2) return "\"...\"";
  if (v.isUndefined()) return "undefined";
  if (v.isNull()) return "null";
  if (v.isBool()) return v.getBool() ? "true" : "false";
  if (v.isNumber()) {
    std::ostringstream oss;
    oss << v.getNumber();
    return oss.str();
  }
  if (v.isString()) {
    std::string s = v.getString(rt).utf8(rt);
    if (s.size() > 160) s = s.substr(0, 160) + "...";
    return "\"" + jsonEscape(s) + "\"";
  }
  if (v.isSymbol()) return "\"[Symbol]\"";
  if (v.isBigInt()) return "\"[BigInt]\"";
  if (v.isObject()) {
    jsi::Object obj = v.getObject(rt);
    if (obj.isFunction(rt)) return "\"[Function]\"";
    if (obj.isArray(rt)) {
      jsi::Array arr = obj.getArray(rt);
      size_t len = arr.size(rt);
      std::ostringstream oss;
      oss << "[";
      size_t limit = std::min<size_t>(len, 12);
      for (size_t i = 0; i < limit; ++i) {
        if (i > 0) oss << ",";
        oss << jsValueSummary(rt, arr.getValueAtIndex(rt, i), depth + 1);
      }
      if (len > limit) oss << ",\"...(" << len << ")\"";
      oss << "]";
      return oss.str();
    }
    if (obj.isHostObject(rt)) return "\"[HostObject]\"";
    try {
      jsi::Array names = obj.getPropertyNames(rt);
      size_t len = names.size(rt);
      std::ostringstream oss;
      oss << "{";
      size_t limit = std::min<size_t>(len, 12);
      for (size_t i = 0; i < limit; ++i) {
        if (i > 0) oss << ",";
        std::string key = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
        oss << "\"" << jsonEscape(key) << "\":";
        oss << jsValueSummary(rt, obj.getProperty(rt, key.c_str()), depth + 1);
      }
      if (len > limit) oss << ",\"__more__\":" << (len - limit);
      oss << "}";
      return oss.str();
    } catch (...) {
      return "\"[Object]\"";
    }
  }
  return "null";
}

double HostState::nowMs() const {
  auto elapsed = std::chrono::duration<double, std::milli>(
      std::chrono::steady_clock::now() - startTime);
  return elapsed.count() + virtualNowMs;
}

void HostState::logModule(const std::string& kind,
                          const std::string& module,
                          const std::string& method,
                          bool implemented,
                          const std::string& detail) {
  moduleLogs.push_back({kind, module, method, implemented, detail});
  if (implemented) {
    implementedModulesHit.insert(module);
  } else if (!method.empty()) {
    unimplementedMethods.insert(module + "." + method);
  } else {
    unimplementedModules.insert(module);
  }
  std::cerr << "[" << kind << "] " << module
            << (method.empty() ? "" : ("." + method))
            << (implemented ? " [OK]" : " [UNIMPLEMENTED]")
            << (detail.empty() ? "" : (" " + detail)) << "\n";
}

void HostState::recordNoop(const std::string& module,
                           const std::string& method,
                           const std::string& reason) {
  auto key = std::make_pair(module, method);
  auto& rec = noopCalls[key];
  if (rec.count == 0) {
    rec.module = module;
    rec.method = method;
    rec.reason = reason;
  }
  ++rec.count;
  ++totalNoopCalls;
  std::cerr << "[NOOP] " << module << "." << method << " (" << reason << ")\n";
}

void HostState::logUi(const std::string& surface,
                      const std::string& method,
                      const std::string& argsSummary) {
  const std::string phase = inRunApplication ? "runApplication" : "eval";
  uiCalls.push_back({surface, phase, method, argsSummary});
  if (inRunApplication) {
    ++runApplicationUiCalls;
  }
  std::cerr << "[UI:" << surface << ":" << phase << "] " << method << "(" << argsSummary << ")\n";
}

void HostState::recordFatalException() {
  hasFatalExceptions = true;
  if (inRunApplication) {
    hasFatalRunAppException = true;
  } else {
    hasFatalEvalException = true;
  }
}

jsi::Function HostState::makeJsRecordCallFn(jsi::Runtime& rt) {
  HostState* st = this;
  return jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "__openpeachRecordCall"),
      5,
      [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string kind = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "js";
        std::string mod = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
        std::string method = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
        bool impl = (count >= 4 && args[3].isBool()) ? args[3].getBool() : true;
        std::string detail = (count >= 5 && args[4].isString()) ? args[4].asString(rt).utf8(rt) : "";
        st->logModule(kind, mod, method, impl, detail);
        return jsi::Value::undefined();
      });
}

jsi::Function HostState::makeJsRecordNoopFn(jsi::Runtime& rt) {
  HostState* st = this;
  return jsi::Function::createFromHostFunction(
      rt,
      jsi::PropNameID::forAscii(rt, "__openpeachRecordNoop"),
      3,
      [st](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        std::string mod = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
        std::string method = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
        std::string reason = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
        st->recordNoop(mod, method, reason);
        return jsi::Value::undefined();
      });
}

} // namespace openpeach
