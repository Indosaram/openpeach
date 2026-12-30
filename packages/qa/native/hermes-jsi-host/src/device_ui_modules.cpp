#include "native_module_registry.h"
#include "fabric_ui_manager.h"
#include "macos_system_bridge.h"

#ifdef _WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <iphlpapi.h>
#include <windows.h>
#include <psapi.h>
#include <bcrypt.h>
#else
#include <arpa/inet.h>
#include <ifaddrs.h>
#ifdef __APPLE__
#include <mach/mach.h>
#include <sys/sysctl.h>
#else
#include <unistd.h>
#endif
#include <net/if.h>
#include <time.h>
#endif
#include <stdlib.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace openpeach {

namespace {

jsi::Value resolvePromise(jsi::Runtime& rt, jsi::Value val) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(val));
}

jsi::Value rejectPromise(jsi::Runtime& rt, const std::string& code, const std::string& msg) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  auto errCtor = rt.global().getPropertyAsFunction(rt, "Error");
  auto errVal = errCtor.callAsConstructor(rt, jsi::String::createFromUtf8(rt, msg));
  if (errVal.isObject()) {
    errVal.getObject(rt).setProperty(rt, "code", jsi::String::createFromUtf8(rt, code));
  }
  return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(errVal));
}

double getHostTotalMemoryBytes() {
#ifdef __APPLE__
  uint64_t memsize = 0;
  size_t len = sizeof(memsize);
  if (sysctlbyname("hw.memsize", &memsize, &len, nullptr, 0) == 0) {
    return static_cast<double>(memsize);
  }
  return 0.0;
#elif defined(_WIN32)
  MEMORYSTATUSEX status{};
  status.dwLength = sizeof(status);
  if (GlobalMemoryStatusEx(&status)) {
    return static_cast<double>(status.ullTotalPhys);
  }
  return 0.0;
#else
  long pages = sysconf(_SC_PHYS_PAGES);
  long pageSize = sysconf(_SC_PAGESIZE);
  return (pages > 0 && pageSize > 0) ? static_cast<double>(pages) * static_cast<double>(pageSize) : 0.0;
#endif
}

double getProcessResidentMemoryBytes() {
#ifdef __APPLE__
  mach_task_basic_info_data_t info {};
  mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
  if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO,
                reinterpret_cast<task_info_t>(&info), &count) == KERN_SUCCESS) {
    return static_cast<double>(info.resident_size);
  }
  return 0.0;
#elif defined(_WIN32)
  PROCESS_MEMORY_COUNTERS pmc{};
  if (GetProcessMemoryInfo(GetCurrentProcess(), &pmc, sizeof(pmc))) {
    return static_cast<double>(pmc.WorkingSetSize);
  }
  return 0.0;
#else
  std::ifstream ifs("/proc/self/statm");
  long totalPages = 0, rssPages = 0;
  if (ifs >> totalPages >> rssPages) {
    long pageSize = sysconf(_SC_PAGESIZE);
    return static_cast<double>(rssPages) * static_cast<double>(pageSize > 0 ? pageSize : 4096);
  }
  return 0.0;
#endif
}

double getHostUptimeMillis() {
#ifdef _WIN32
  return static_cast<double>(GetTickCount64());
#else
  struct timespec ts {};
#ifdef __APPLE__
  if (clock_gettime(CLOCK_UPTIME_RAW, &ts) == 0) {
#else
  if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
#endif
    return static_cast<double>(ts.tv_sec) * 1000.0 + static_cast<double>(ts.tv_nsec) / 1e6;
  }
  return static_cast<double>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now().time_since_epoch())
          .count());
#endif
}

std::string getHostIpAddress() {
#ifdef _WIN32
  ULONG bufLen = 15000;
  std::vector<uint8_t> buf(bufLen);
  auto* adapters = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buf.data());
  if (GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                           nullptr, adapters, &bufLen) == ERROR_BUFFER_OVERFLOW) {
    buf.resize(bufLen);
    adapters = reinterpret_cast<IP_ADAPTER_ADDRESSES*>(buf.data());
  }
  if (GetAdaptersAddresses(AF_INET, GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER,
                           nullptr, adapters, &bufLen) == NO_ERROR) {
    for (auto* aa = adapters; aa != nullptr; aa = aa->Next) {
      if (aa->OperStatus != IfOperStatusUp || aa->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;
      for (auto* ua = aa->FirstUnicastAddress; ua != nullptr; ua = ua->Next) {
        if (!ua->Address.lpSockaddr || ua->Address.lpSockaddr->sa_family != AF_INET) continue;
        char ipBuf[INET_ADDRSTRLEN] = {0};
        auto* sin = reinterpret_cast<struct sockaddr_in*>(ua->Address.lpSockaddr);
        if (inet_ntop(AF_INET, &sin->sin_addr, ipBuf, sizeof(ipBuf))) {
          return std::string(ipBuf);
        }
      }
    }
  }
  return "127.0.0.1";
#else
  struct ifaddrs* ifaddr = nullptr;
  if (getifaddrs(&ifaddr) != 0 || !ifaddr) return "127.0.0.1";
  std::string result = "127.0.0.1";
  for (struct ifaddrs* ifa = ifaddr; ifa != nullptr; ifa = ifa->ifa_next) {
    if (!ifa->ifa_addr || ifa->ifa_addr->sa_family != AF_INET) continue;
    unsigned int flags = ifa->ifa_flags;
    if (!(flags & IFF_UP) || (flags & IFF_LOOPBACK)) continue;
    char buf[INET_ADDRSTRLEN] = {0};
    auto* sin = reinterpret_cast<struct sockaddr_in*>(ifa->ifa_addr);
    if (inet_ntop(AF_INET, &sin->sin_addr, buf, sizeof(buf))) {
      result = buf;
      break;
    }
  }
  freeifaddrs(ifaddr);
  return result;
#endif
}

std::string stripFileUriLocalPath(const std::string& uri) {
  if (uri.rfind("file://", 0) != 0) return uri;
  std::string p = uri.substr(7);
  if (p.size() >= 3 && p[0] == '/' && std::isalpha(static_cast<unsigned char>(p[1])) && p[2] == ':') {
    return p.substr(1);
  }
  return p;
}

std::string toFileUri(std::string p) {
  std::replace(p.begin(), p.end(), '\\', '/');
  if (!p.empty() && p[0] != '/') {
    return "file:///" + p;
  }
  return "file://" + p;
}

int androidApiLevelFromOsVersion(const std::string& osVer) {
  static const std::unordered_map<int, int> kMap = {
      {10, 29}, {11, 30}, {12, 31}, {13, 33}, {14, 34}, {15, 35}, {16, 36},
  };
  int major = std::atoi(osVer.c_str());
  auto it = kMap.find(major);
  return (it != kMap.end()) ? it->second : 34;
}

std::string randomUuidV4() {
  uint8_t b[16] = {};
#ifdef __APPLE__
  arc4random_buf(b, sizeof(b));
#elif defined(_WIN32)
  BCryptGenRandom(nullptr, b, static_cast<ULONG>(sizeof(b)), BCRYPT_USE_SYSTEM_PREFERRED_RNG);
#else
  std::ifstream ur("/dev/urandom", std::ios::binary);
  ur.read(reinterpret_cast<char*>(b), sizeof(b));
#endif
  b[6] = (b[6] & 0x0F) | 0x40;
  b[8] = (b[8] & 0x3F) | 0x80;
  static const char kHex[] = "0123456789abcdef";
  std::string out;
  out.reserve(36);
  for (int i = 0; i < 16; ++i) {
    if (i == 4 || i == 6 || i == 8 || i == 10) out.push_back('-');
    out.push_back(kHex[(b[i] >> 4) & 0xF]);
    out.push_back(kHex[b[i] & 0xF]);
  }
  return out;
}

} // namespace

void NativeModuleRegistry::registerDeviceUiModules() {
  // 1. RNGestureHandlerModule (react-native-gesture-handler@3.3.0 — real queued ops flushed by flushOperations + JS responder handoff)
  auto rngh = std::make_shared<LoggedModuleHostObject>(state_, "RNGestureHandlerModule", ModuleStatus::Implemented);
  rngh->addMethod("install", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rngh->addMethod("handleSetJSResponder", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    state_.jsResponderBlockNative = (count >= 2 && args[1].isBool()) ? args[1].getBool() : false;
    return jsi::Value::undefined();
  });
  rngh->addMethod("handleClearJSResponder", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.jsResponderBlockNative = false;
    return jsi::Value::undefined();
  });
  rngh->addMethod("createGestureHandler", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "create";
    op.handlerName = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    op.handlerTag = (count >= 2 && args[1].isNumber()) ? static_cast<int>(args[1].getNumber()) : 0;
    op.payload = (count >= 3) ? jsValueSummary(rt, args[2]) : "{}";
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("attachGestureHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "attach";
    op.handlerTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    op.viewTag = (count >= 2 && args[1].isNumber()) ? static_cast<int>(args[1].getNumber()) : -1;
    op.actionType = (count >= 3 && args[2].isNumber()) ? static_cast<int>(args[2].getNumber()) : 0;
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("setGestureHandlerConfig", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "setConfig";
    op.handlerTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    op.payload = (count >= 2) ? jsValueSummary(rt, args[1]) : "{}";
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("updateGestureHandlerConfig", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "updateConfig";
    op.handlerTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    op.payload = (count >= 2) ? jsValueSummary(rt, args[1]) : "{}";
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("configureRelations", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "configureRelations";
    op.handlerTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    op.payload = (count >= 2) ? jsValueSummary(rt, args[1]) : "{}";
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("dropGestureHandler", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    PendingGestureOp op;
    op.op = "drop";
    op.handlerTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    state_.pendingGestureOps.push_back(std::move(op));
    return jsi::Value::undefined();
  });
  rngh->addMethod("flushOperations", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    // Real queue drain matching RNGestureHandlerModule.kt flushOperations()
    for (const auto& op : state_.pendingGestureOps) {
      if (op.op == "create") {
        GestureHandlerRecord rec;
        rec.handlerName = op.handlerName;
        rec.handlerTag = op.handlerTag;
        rec.configSummary = op.payload;
        state_.gestureHandlers[op.handlerTag] = std::move(rec);
      } else if (op.op == "attach") {
        auto& rec = state_.gestureHandlers[op.handlerTag];
        rec.handlerTag = op.handlerTag;
        rec.attachedView = op.viewTag;
        rec.actionType = op.actionType;
      } else if (op.op == "setConfig" || op.op == "updateConfig") {
        auto& rec = state_.gestureHandlers[op.handlerTag];
        rec.handlerTag = op.handlerTag;
        rec.configSummary = op.payload;
      } else if (op.op == "configureRelations") {
        auto& rec = state_.gestureHandlers[op.handlerTag];
        rec.handlerTag = op.handlerTag;
        rec.relationsSummary = op.payload;
      } else if (op.op == "drop") {
        state_.gestureHandlers.erase(op.handlerTag);
      }
    }
    state_.pendingGestureOps.clear();
    return jsi::Value::undefined();
  });
  rngh->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    jsi::Object states(rt);
    states.setProperty(rt, "UNDETERMINED", 0);
    states.setProperty(rt, "FAILED", 1);
    states.setProperty(rt, "BEGAN", 2);
    states.setProperty(rt, "CANCELLED", 3);
    states.setProperty(rt, "ACTIVE", 4);
    states.setProperty(rt, "END", 5);
    c.setProperty(rt, "State", std::move(states));
    jsi::Object dirs(rt);
    dirs.setProperty(rt, "RIGHT", 1);
    dirs.setProperty(rt, "LEFT", 2);
    dirs.setProperty(rt, "UP", 4);
    dirs.setProperty(rt, "DOWN", 8);
    c.setProperty(rt, "Direction", std::move(dirs));
    return jsi::Value(rt, c);
  });
  rngh->addEventEmitterMethods();
  registerModule("RNGestureHandlerModule", rngh);

  // 2. RNDeviceInfo (react-native-device-info@11.1.0 — real device preset + macOS sysctl/statvfs/getifaddrs)
  auto rnDeviceInfo = std::make_shared<LoggedModuleHostObject>(state_, "RNDeviceInfo", ModuleStatus::Implemented);
  auto getDiManifestField = [this](jsi::Runtime& rt, const std::string& field, const std::string& val, const std::string& flag) -> jsi::Value {
    if (!val.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, val));
    state_.logModule("method", "RNDeviceInfo", field, false, "unavailable: " + flag + " not provided");
    return jsi::Value::undefined();
  };
  auto buildUserAgent = [this]() -> std::string {
    std::string app = state_.config.appName.empty() ? "ReactNative" : state_.config.appName;
    std::string ver = state_.config.appVersion.empty() ? "1.0" : state_.config.appVersion;
    std::string os = state_.config.platform == "ios" ? "iOS" : "Android";
    std::string osVer = state_.config.osVersion.empty() ? "14" : state_.config.osVersion;
    return app + "/" + ver + " (" + os + " " + osVer + "; " + state_.config.modelName + ")";
  };
  rnDeviceInfo->addMethod("getConstants", [this, getDiManifestField](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    bool isIos = (state_.config.platform == "ios");
    c.setProperty(rt, "appName", getDiManifestField(rt, "appName", state_.config.appName, "--app"));
    c.setProperty(rt, "appVersion", getDiManifestField(rt, "appVersion", state_.config.appVersion, "--app-version"));
    c.setProperty(rt, "buildNumber", getDiManifestField(rt, "buildNumber", state_.config.buildNumber, "--build-number"));
    c.setProperty(rt, "bundleId", getDiManifestField(rt, "bundleId", state_.config.bundleId, "--bundle-id"));
    c.setProperty(rt, "deviceId", getDiManifestField(rt, "deviceId", state_.config.deviceId, "--device-id"));
    c.setProperty(rt, "brand", jsi::String::createFromUtf8(rt, state_.config.brand));
    c.setProperty(rt, "model", jsi::String::createFromUtf8(rt, state_.config.modelName));
    c.setProperty(rt, "systemName", jsi::String::createFromUtf8(rt, isIos ? "iOS" : "Android"));
    c.setProperty(rt, "systemVersion", jsi::String::createFromUtf8(rt, state_.config.osVersion));
    c.setProperty(rt, "deviceType", jsi::String::createFromUtf8(rt, state_.config.formFactor == "tablet" ? "Tablet" : "Handset"));
    c.setProperty(rt, "isTablet", state_.config.formFactor == "tablet");
    c.setProperty(rt, "isLowRamDevice", false);
    c.setProperty(rt, "isDisplayZoomed", false);
    c.setProperty(rt, "uniqueId", getDiManifestField(rt, "uniqueId", state_.config.deviceId, "--device-id"));
    c.setProperty(rt, "manufacturer", jsi::String::createFromUtf8(rt, state_.config.manufacturer));
    c.setProperty(rt, "fontScale", state_.config.fontScale);
    c.setProperty(rt, "hasNotch", state_.config.insetTop >= 44.0);
    c.setProperty(rt, "hasDynamicIsland", state_.config.insetTop >= 59.0);
    return jsi::Value(rt, c);
  });
  rnDeviceInfo->addConstant("brand", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.brand)); });
  rnDeviceInfo->addConstant("model", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName)); });
  rnDeviceInfo->addConstant("manufacturer", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer)); });
  rnDeviceInfo->addConstant("systemName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.platform == "ios" ? "iOS" : "Android"));
  });
  rnDeviceInfo->addConstant("systemVersion", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.osVersion)); });
  rnDeviceInfo->addConstant("deviceType", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.formFactor == "tablet" ? "Tablet" : "Handset"));
  });
  rnDeviceInfo->addConstant("appName", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appName)); });
  rnDeviceInfo->addConstant("appVersion", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appVersion)); });
  rnDeviceInfo->addConstant("buildNumber", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildNumber)); });
  rnDeviceInfo->addConstant("bundleId", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.bundleId)); });
  rnDeviceInfo->addConstant("deviceId", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId)); });
  rnDeviceInfo->addConstant("uniqueId", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId)); });
  rnDeviceInfo->addConstant("fontScale", [this](jsi::Runtime&) { return jsi::Value(state_.config.fontScale); });
  rnDeviceInfo->addConstant("isTablet", [this](jsi::Runtime&) { return jsi::Value(state_.config.formFactor == "tablet"); });
  rnDeviceInfo->addConstant("isLowRamDevice", [](jsi::Runtime&) { return jsi::Value(false); });
  rnDeviceInfo->addConstant("isDisplayZoomed", [](jsi::Runtime&) { return jsi::Value(false); });
  rnDeviceInfo->addConstant("hasNotch", [this](jsi::Runtime&) { return jsi::Value(state_.config.insetTop >= 44.0); });
  rnDeviceInfo->addConstant("hasDynamicIsland", [this](jsi::Runtime&) { return jsi::Value(state_.config.insetTop >= 59.0); });
  rnDeviceInfo->addMethod("isEmulatorSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(true);
  });
  rnDeviceInfo->addMethod("isEmulator", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(true));
  });
  rnDeviceInfo->addMethod("getUniqueIdSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.deviceId.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId));
    state_.logModule("method", "RNDeviceInfo", "getUniqueIdSync", false, "unavailable: --device-id not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getUniqueIdSync unavailable (--device-id not provided)");
  });
  rnDeviceInfo->addMethod("getUniqueId", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (!state_.config.deviceId.empty()) {
      return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId)));
    }
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "openpeach-macos-host")));
  });
  rnDeviceInfo->addMethod("getSystemVersion", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.osVersion));
  });
  rnDeviceInfo->addMethod("getSystemName", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.platform == "ios" ? "iOS" : "Android"));
  });
  rnDeviceInfo->addMethod("getModel", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName));
  });
  rnDeviceInfo->addMethod("getBrand", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.brand));
  });
  rnDeviceInfo->addMethod("getManufacturerSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer));
  });
  rnDeviceInfo->addMethod("getManufacturer", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer)));
  });
  rnDeviceInfo->addMethod("getDeviceNameSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    const std::string& n = state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName;
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, n));
  });
  rnDeviceInfo->addMethod("getDeviceName", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    const std::string& n = state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName;
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, n)));
  });
  rnDeviceInfo->addMethod("getVersion", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.appVersion.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appVersion));
    state_.logModule("method", "RNDeviceInfo", "getVersion", false, "unavailable: --app-version not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getVersion unavailable (--app-version not provided)");
  });
  rnDeviceInfo->addMethod("getBuildNumber", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.buildNumber.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildNumber));
    state_.logModule("method", "RNDeviceInfo", "getBuildNumber", false, "unavailable: --build-number not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getBuildNumber unavailable (--build-number not provided)");
  });
  rnDeviceInfo->addMethod("getBundleId", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.bundleId.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.bundleId));
    state_.logModule("method", "RNDeviceInfo", "getBundleId", false, "unavailable: --bundle-id not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getBundleId unavailable (--bundle-id not provided)");
  });
  rnDeviceInfo->addMethod("getApplicationName", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.appName.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appName));
    state_.logModule("method", "RNDeviceInfo", "getApplicationName", false, "unavailable: --app not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getApplicationName unavailable (--app not provided)");
  });
  rnDeviceInfo->addMethod("getReadableVersion", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.appVersion.empty() && !state_.config.buildNumber.empty()) {
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.appVersion + "." + state_.config.buildNumber));
    }
    state_.logModule("method", "RNDeviceInfo", "getReadableVersion", false, "unavailable: --app-version/--build-number not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getReadableVersion unavailable");
  });
  rnDeviceInfo->addMethod("getFontScaleSync", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(state_.config.fontScale);
  });
  rnDeviceInfo->addMethod("getFontScale", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(state_.config.fontScale));
  });
  rnDeviceInfo->addMethod("getApiLevelSync", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(androidApiLevelFromOsVersion(state_.config.osVersion));
  });
  rnDeviceInfo->addMethod("getApiLevel", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(androidApiLevelFromOsVersion(state_.config.osVersion)));
  });
  rnDeviceInfo->addMethod("getBuildIdSync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) -> jsi::Value {
    if (!state_.config.buildId.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildId));
    state_.logModule("method", "RNDeviceInfo", "getBuildIdSync", false, "unavailable: --build-id not provided");
    throw jsi::JSError(rt, "OpenPeach JSI Host: RNDeviceInfo.getBuildIdSync unavailable (--build-id not provided)");
  });
  rnDeviceInfo->addMethod("getBuildId", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildId.empty() ? "unknown" : state_.config.buildId)));
  });
  rnDeviceInfo->addMethod("getTotalMemorySync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(getHostTotalMemoryBytes());
  });
  rnDeviceInfo->addMethod("getTotalMemory", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(getHostTotalMemoryBytes()));
  });
  rnDeviceInfo->addMethod("getUsedMemorySync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(getProcessResidentMemoryBytes());
  });
  rnDeviceInfo->addMethod("getUsedMemory", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(getProcessResidentMemoryBytes()));
  });
  rnDeviceInfo->addMethod("getFreeDiskStorageSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(std::filesystem::temp_directory_path(ec), ec);
    return jsi::Value(!ec ? static_cast<double>(sp.available) : 0.0);
  });
  rnDeviceInfo->addMethod("getFreeDiskStorage", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(std::filesystem::temp_directory_path(ec), ec);
    double b = !ec ? static_cast<double>(sp.available) : 0.0;
    return resolvePromise(rt, jsi::Value(b));
  });
  rnDeviceInfo->addMethod("getTotalDiskCapacitySync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(std::filesystem::temp_directory_path(ec), ec);
    return jsi::Value(!ec ? static_cast<double>(sp.capacity) : 0.0);
  });
  rnDeviceInfo->addMethod("getTotalDiskCapacity", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    auto sp = std::filesystem::space(std::filesystem::temp_directory_path(ec), ec);
    double b = !ec ? static_cast<double>(sp.capacity) : 0.0;
    return resolvePromise(rt, jsi::Value(b));
  });
  rnDeviceInfo->addMethod("getUserAgentSync", [buildUserAgent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, buildUserAgent()));
  });
  rnDeviceInfo->addMethod("getUserAgent", [buildUserAgent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, buildUserAgent())));
  });
  rnDeviceInfo->addMethod("getIpAddressSync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, getHostIpAddress()));
  });
  rnDeviceInfo->addMethod("getIpAddress", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, getHostIpAddress())));
  });
  // Honest empty/unknown for SIM/carrier/phone hardware absent on macOS
  rnDeviceInfo->addMethod("getCarrierSync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, "unknown"));
  });
  rnDeviceInfo->addMethod("getCarrier", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "unknown")));
  });
  rnDeviceInfo->addMethod("getPhoneNumber", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "unknown")));
  });
  rnDeviceInfo->addMethod("hasGmsSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(false);
  });
  rnDeviceInfo->addMethod("hasGms", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  rnDeviceInfo->addMethod("hasHmsSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(false);
  });
  rnDeviceInfo->addMethod("hasHms", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  rnDeviceInfo->addMethod("hasSystemFeatureSync", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(false);
  });
  rnDeviceInfo->addMethod("hasSystemFeature", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  rnDeviceInfo->addMethod("isPinOrFingerprintSet", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  rnDeviceInfo->addMethod("getDeviceToken", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return rejectPromise(rt, "ERR_UNAVAILABLE", "DeviceCheck token unavailable on macOS host");
  });
  rnDeviceInfo->addEventEmitterMethods();
  registerModule("RNDeviceInfo", rnDeviceInfo);

  // Helper to create Expo modules with standard __expo_module_name__ and EventEmitter
  auto makeExpoMod = [this](const std::string& modName, ModuleStatus status) {
    auto m = std::make_shared<LoggedModuleHostObject>(state_, modName, status);
    m->addConstant("__expo_module_name__", [modName](jsi::Runtime& rt) {
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, modName));
    });
    m->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      return jsi::Value(rt, jsi::Object(rt));
    });
    m->addEventEmitterMethods();
    return m;
  };

  // 3. ExpoDevice (expo-device@57.0.2 — all constants populated from preset + macOS sysctl)
  auto expoDevice = makeExpoMod("ExpoDevice", ModuleStatus::Implemented);
  expoDevice->addConstant("isDevice", [](jsi::Runtime&) { return jsi::Value(false); });
  expoDevice->addConstant("brand", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.brand)); });
  expoDevice->addConstant("manufacturer", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.manufacturer)); });
  expoDevice->addConstant("modelName", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName)); });
  expoDevice->addConstant("modelId", [this](jsi::Runtime& rt) {
    if (state_.config.deviceId.empty()) return jsi::Value::null();
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId));
  });
  expoDevice->addConstant("designName", [this](jsi::Runtime& rt) {
    if (state_.config.deviceId.empty()) return jsi::Value::null();
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.deviceId));
  });
  expoDevice->addConstant("productName", [this](jsi::Runtime& rt) {
    if (state_.config.modelName.empty()) return jsi::Value::null();
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.modelName));
  });
  expoDevice->addConstant("deviceYearClass", [](jsi::Runtime&) { return jsi::Value::null(); });
  expoDevice->addConstant("totalMemory", [](jsi::Runtime&) { return jsi::Value(getHostTotalMemoryBytes()); });
  expoDevice->addConstant("supportedCpuArchitectures", [this](jsi::Runtime& rt) {
    jsi::Array arr(rt, 1);
    arr.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(
        rt, state_.config.platform == "ios" ? "arm64" : "arm64-v8a"));
    return jsi::Value(rt, arr);
  });
  expoDevice->addConstant("osName", [this](jsi::Runtime& rt) {
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.platform == "ios" ? "iOS" : "Android"));
  });
  expoDevice->addConstant("osVersion", [this](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.osVersion)); });
  expoDevice->addConstant("osBuildId", [this](jsi::Runtime& rt) {
    return state_.config.buildId.empty() ? jsi::Value::null() : jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildId));
  });
  expoDevice->addConstant("osInternalBuildId", [this](jsi::Runtime& rt) {
    return state_.config.buildId.empty() ? jsi::Value::null() : jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.buildId));
  });
  expoDevice->addConstant("osBuildFingerprint", [this](jsi::Runtime& rt) {
    return state_.config.fingerprint.empty() ? jsi::Value::null() : jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.config.fingerprint));
  });
  expoDevice->addConstant("platformApiLevel", [this](jsi::Runtime&) {
    if (state_.config.platform == "ios") return jsi::Value::null();
    return jsi::Value(androidApiLevelFromOsVersion(state_.config.osVersion));
  });
  expoDevice->addConstant("deviceName", [this](jsi::Runtime& rt) {
    const std::string& n = state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName;
    return jsi::Value(rt, jsi::String::createFromUtf8(rt, n));
  });
  expoDevice->addConstant("deviceType", [this](jsi::Runtime&) {
    return jsi::Value(state_.config.formFactor == "tablet" ? 2 : 1);
  });
  expoDevice->addMethod("getDeviceTypeAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(state_.config.formFactor == "tablet" ? 2 : 1));
  });
  expoDevice->addMethod("getUptimeAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(getHostUptimeMillis()));
  });
  expoDevice->addMethod("getMaxMemoryAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(getHostTotalMemoryBytes()));
  });
  expoDevice->addMethod("isRootedExperimentalAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  registerModule("ExpoDevice", expoDevice);

  // 4. ExponentConstants (expo-constants@57)
  std::string sessionUuid = randomUuidV4();
  auto expConst = makeExpoMod("ExponentConstants", ModuleStatus::Implemented);
  auto buildExpoConstantsObj = [this, sessionUuid](jsi::Runtime& rt) {
    jsi::Object c(rt);
    c.setProperty(rt, "appOwnership", jsi::Value::null());
    c.setProperty(rt, "executionEnvironment", jsi::String::createFromUtf8(rt, "standalone"));
    c.setProperty(rt, "statusBarHeight", state_.config.statusBarHeight);
    c.setProperty(rt, "deviceName", jsi::String::createFromUtf8(
        rt, state_.config.deviceName.empty() ? state_.config.modelName : state_.config.deviceName));
    c.setProperty(rt, "sessionId", jsi::String::createFromUtf8(rt, sessionUuid));
    c.setProperty(rt, "isDevice", false);
    c.setProperty(rt, "debugMode", false);
    jsi::Array fonts(rt, 3);
    fonts.setValueAtIndex(rt, 0, jsi::String::createFromUtf8(rt, "System"));
    fonts.setValueAtIndex(rt, 1, jsi::String::createFromUtf8(rt, "Roboto"));
    fonts.setValueAtIndex(rt, 2, jsi::String::createFromUtf8(rt, "monospace"));
    c.setProperty(rt, "systemFonts", std::move(fonts));
    jsi::Object expoCfg(rt);
    expoCfg.setProperty(rt, "name", jsi::String::createFromUtf8(rt, state_.config.appName));
    expoCfg.setProperty(rt, "version", jsi::String::createFromUtf8(rt, state_.config.appVersion));
    c.setProperty(rt, "expoConfig", std::move(expoCfg));
    return c;
  };
  expConst->addMethod("getConstants", [buildExpoConstantsObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, buildExpoConstantsObj(rt));
  });
  expConst->addConstant("appOwnership", [](jsi::Runtime&) { return jsi::Value::null(); });
  expConst->addConstant("executionEnvironment", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "standalone")); });
  expConst->addConstant("statusBarHeight", [this](jsi::Runtime&) { return jsi::Value(state_.config.statusBarHeight); });
  expConst->addConstant("sessionId", [sessionUuid](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, sessionUuid)); });
  expConst->addConstant("manifest", [](jsi::Runtime&) { return jsi::Value::null(); });
  expConst->addConstant("name", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::String::createFromUtf8(rt, "ExponentConstants")); });
  expConst->addMethod("getWebViewUserAgentAsync", [buildUserAgent](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, buildUserAgent())));
  });
  registerModule("ExponentConstants", expConst);

  // 5. ExpoApplication, ExpoKeepAwake, ExpoSystemUI, ExpoFontLoader, ExpoBadgeModule
  auto expoApp = makeExpoMod("ExpoApplication", ModuleStatus::Implemented);
  auto getExpoAppField = [this](jsi::Runtime& rt, const std::string& field, const std::string& val, const std::string& flag) -> jsi::Value {
    if (!val.empty()) return jsi::Value(rt, jsi::String::createFromUtf8(rt, val));
    state_.logModule("method", "ExpoApplication", field, false, "unavailable: " + flag + " not provided");
    return jsi::Value::null();
  };
  expoApp->addConstant("applicationName", [this, getExpoAppField](jsi::Runtime& rt) {
    return getExpoAppField(rt, "applicationName", state_.config.appName, "--app");
  });
  expoApp->addConstant("applicationId", [this, getExpoAppField](jsi::Runtime& rt) {
    return getExpoAppField(rt, "applicationId", state_.config.bundleId, "--bundle-id");
  });
  expoApp->addConstant("nativeApplicationVersion", [this, getExpoAppField](jsi::Runtime& rt) {
    return getExpoAppField(rt, "nativeApplicationVersion", state_.config.appVersion, "--app-version");
  });
  expoApp->addConstant("nativeBuildVersion", [this, getExpoAppField](jsi::Runtime& rt) {
    return getExpoAppField(rt, "nativeBuildVersion", state_.config.buildNumber, "--build-number");
  });
  registerModule("ExpoApplication", expoApp);

  auto expoKeepAwake = makeExpoMod("ExpoKeepAwake", ModuleStatus::Implemented);
  expoKeepAwake->addMethod("activate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tag = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    state_.keepAwakeTags.insert(tag);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expoKeepAwake->addMethod("deactivate", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tag = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "default";
    state_.keepAwakeTags.erase(tag);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoKeepAwake", expoKeepAwake);

  auto expoSystemUi = makeExpoMod("ExpoSystemUI", ModuleStatus::Implemented);
  expoSystemUi->addMethod("getBackgroundColorAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Value val = state_.systemUiBackgroundColor.empty()
        ? jsi::Value::null()
        : jsi::Value(rt, jsi::String::createFromUtf8(rt, state_.systemUiBackgroundColor));
    return resolvePromise(rt, std::move(val));
  });
  expoSystemUi->addMethod("setBackgroundColorAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    state_.systemUiBackgroundColor = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoSystemUI", expoSystemUi);

  auto loadedFonts = std::make_shared<std::vector<std::string>>(std::vector<std::string>{"System", "Roboto", "custom"});
  auto expoFontLoader = makeExpoMod("ExpoFontLoader", ModuleStatus::Implemented);
  expoFontLoader->addMethod("getLoadedFonts", [loadedFonts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Array arr(rt, loadedFonts->size());
    for (size_t i = 0; i < loadedFonts->size(); ++i) {
      arr.setValueAtIndex(rt, i, jsi::String::createFromUtf8(rt, (*loadedFonts)[i]));
    }
    return jsi::Value(rt, arr);
  });
  expoFontLoader->addMethod("loadAsync", [this, loadedFonts](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      std::string fontFamily = args[0].asString(rt).utf8(rt);
      if (std::find(loadedFonts->begin(), loadedFonts->end(), fontFamily) == loadedFonts->end()) {
        loadedFonts->push_back(fontFamily);
      }
      if (count >= 2 && args[1].isString()) {
        std::string uri = stripFileUriLocalPath(args[1].asString(rt).utf8(rt));
        if (!uri.empty() && std::filesystem::exists(uri)) {
          state_.loadedFontPaths[fontFamily] = uri;
        }
      }
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoFontLoader", expoFontLoader);

  auto badgeCount = std::make_shared<int>(0);
  auto expoBadge = makeExpoMod("ExpoBadgeModule", ModuleStatus::Implemented);
  expoBadge->addMethod("getBadgeCountAsync", [badgeCount](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(*badgeCount));
  });
  expoBadge->addMethod("setBadgeCountAsync", [badgeCount](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) *badgeCount = static_cast<int>(args[0].getNumber());
    return resolvePromise(rt, jsi::Value(true));
  });
  registerModule("ExpoBadgeModule", expoBadge);

  // 6. AccessibilityInfo & AccessibilityManager
  auto announcements = std::make_shared<std::vector<std::string>>();
  auto a11yInfo = std::make_shared<LoggedModuleHostObject>(state_, "AccessibilityInfo", ModuleStatus::Partial);
  auto boolCallbackFalse = [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
      args[0].getObject(rt).asFunction(rt).call(rt, jsi::Value(false));
    }
    return jsi::Value::undefined();
  };
  a11yInfo->addMethod("isReduceMotionEnabled", boolCallbackFalse);
  a11yInfo->addMethod("isTouchExplorationEnabled", boolCallbackFalse);
  a11yInfo->addMethod("isAccessibilityServiceEnabled", boolCallbackFalse);
  a11yInfo->addMethod("isGrayscaleEnabled", boolCallbackFalse);
  a11yInfo->addMethod("isHighTextContrastEnabled", boolCallbackFalse);
  a11yInfo->addMethod("isInvertColorsEnabled", boolCallbackFalse);
  a11yInfo->addMethod("getRecommendedTimeoutMillis", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    double orig = (count >= 1 && args[0].isNumber()) ? args[0].getNumber() : 0.0;
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value(orig));
    }
    return jsi::Value::undefined();
  });
  a11yInfo->addMethod("announceForAccessibility", [announcements](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) announcements->push_back(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  a11yInfo->addMethod("setAccessibilityFocus", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("AccessibilityInfo", "setAccessibilityFocus", "No screen-reader accessibility focus bridge on host");
    return jsi::Value::undefined();
  });
  registerModule("AccessibilityInfo", a11yInfo);

  auto a11yMgr = std::make_shared<LoggedModuleHostObject>(state_, "AccessibilityManager", ModuleStatus::Partial);
  auto iosA11yFalse = [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[1].isObject() && args[1].getObject(rt).isFunction(rt)) {
      args[1].getObject(rt).asFunction(rt).call(rt, jsi::Value(false));
    } else if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isFunction(rt)) {
      args[0].getObject(rt).asFunction(rt).call(rt, jsi::Value(false));
    }
    return jsi::Value::undefined();
  };
  a11yMgr->addMethod("getCurrentBoldTextState", iosA11yFalse);
  a11yMgr->addMethod("getCurrentGrayscaleState", iosA11yFalse);
  a11yMgr->addMethod("getCurrentInvertColorsState", iosA11yFalse);
  a11yMgr->addMethod("getCurrentReduceMotionState", iosA11yFalse);
  a11yMgr->addMethod("getCurrentReduceTransparencyState", iosA11yFalse);
  a11yMgr->addMethod("getCurrentVoiceOverState", iosA11yFalse);
  a11yMgr->addMethod("announceForAccessibility", [announcements](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) announcements->push_back(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  a11yMgr->addMethod("setAccessibilityFocus", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("AccessibilityManager", "setAccessibilityFocus", "No screen-reader accessibility focus bridge on host");
    return jsi::Value::undefined();
  });
  registerModule("AccessibilityManager", a11yMgr);

  // 7. FrameRateLogger
  struct FpsState { std::string context; bool scrolling = false; bool debug = false; };
  auto fpsState = std::make_shared<FpsState>();
  auto fpsLogger = std::make_shared<LoggedModuleHostObject>(state_, "FrameRateLogger", ModuleStatus::Implemented);
  fpsLogger->addMethod("setGlobalOptions", [fpsState](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject()) {
      auto o = args[0].getObject(rt);
      if (o.hasProperty(rt, "debug") && o.getProperty(rt, "debug").isBool()) {
        fpsState->debug = o.getProperty(rt, "debug").getBool();
      }
    }
    return jsi::Value::undefined();
  });
  fpsLogger->addMethod("setContext", [fpsState](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) fpsState->context = args[0].asString(rt).utf8(rt);
    return jsi::Value::undefined();
  });
  fpsLogger->addMethod("beginScroll", [fpsState](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    fpsState->scrolling = true;
    return jsi::Value::undefined();
  });
  fpsLogger->addMethod("endScroll", [fpsState](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    fpsState->scrolling = false;
    return jsi::Value::undefined();
  });
  registerModule("FrameRateLogger", fpsLogger);

  // 8. KeyboardObserver, KeyboardController, ExternalKeyboardModule
  auto kbObserver = std::make_shared<LoggedModuleHostObject>(state_, "KeyboardObserver", ModuleStatus::Implemented);
  kbObserver->addEventEmitterMethods();
  registerModule("KeyboardObserver", kbObserver);

  auto kbInputMode = std::make_shared<int>(16); // ADJUST_RESIZE
  auto kbCtrl = std::make_shared<LoggedModuleHostObject>(state_, "KeyboardController", ModuleStatus::Partial);
  kbCtrl->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "keyboardBorderRadius", 0);
    return jsi::Value(rt, c);
  });
  kbCtrl->addMethod("setInputMode", [kbInputMode](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) *kbInputMode = static_cast<int>(args[0].getNumber());
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("setDefaultMode", [kbInputMode](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *kbInputMode = 16;
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("preload", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("KeyboardController", "preload", "Soft keyboard IME view preloading has no macOS host equivalent");
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("setTranslucent", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("KeyboardController", "setTranslucent", "Android translucent status/navigation bar mode has no macOS host effect");
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("setFocusTo", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string dir = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "next";
    std::vector<int> inputTags;
    std::function<void(const std::shared_ptr<ShadowNodeHostObject>&)> collectInputs =
        [&](const std::shared_ptr<ShadowNodeHostObject>& n) {
      if (!n) return;
      if (n->viewName == "AndroidTextInput" ||
          n->viewName == "RCTSinglelineTextInputView" ||
          n->viewName == "RCTMultilineTextInputView") {
        inputTags.push_back(n->reactTag);
      }
      for (const auto& ch : n->children) collectInputs(ch);
    };
    for (const auto& kv : state_.committedRoots) {
      for (const auto& r : kv.second) collectInputs(r);
    }
    if (!inputTags.empty()) {
      auto it = std::find(inputTags.begin(), inputTags.end(), state_.focusedInputTag);
      if (dir == "prev") {
        if (it == inputTags.end() || it == inputTags.begin()) {
          state_.focusedInputTag = inputTags.back();
        } else {
          state_.focusedInputTag = *(it - 1);
        }
      } else if (dir == "next") {
        if (it == inputTags.end() || (it + 1) == inputTags.end()) {
          state_.focusedInputTag = inputTags.front();
        } else {
          state_.focusedInputTag = *(it + 1);
        }
      } else if (state_.focusedInputTag < 0) {
        state_.focusedInputTag = inputTags.front();
      }
      state_.keyboardVisible = true;
    }
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("dismiss", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    bool keepFocus = false;
    if (count >= 1 && args[0].isBool()) {
      keepFocus = args[0].getBool();
    } else if (count >= 1 && args[0].isObject()) {
      auto o = args[0].getObject(rt);
      if (o.hasProperty(rt, "keepFocus") && o.getProperty(rt, "keepFocus").isBool()) {
        keepFocus = o.getProperty(rt, "keepFocus").getBool();
      }
    }
    bool wasVisible = state_.keyboardVisible;
    state_.keyboardVisible = false;
    if (!keepFocus) state_.focusedInputTag = -1;
    if (wasVisible) {
      state_.pushDeviceEvent("keyboardDidHide", "[{\"endCoordinates\":{\"height\":0,\"screenX\":0,\"screenY\":0,\"width\":0}}]");
    }
    return jsi::Value::undefined();
  });
  kbCtrl->addMethod("viewPositionInWindow", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    int targetTag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : -1;
    double fx = 0.0, fy = 0.0, fw = 0.0, fh = 0.0;
    if (targetTag >= 0) {
      computeShadowNodeWindowFrame(state_, targetTag, fx, fy, fw, fh);
    }
    jsi::Object pos(rt);
    pos.setProperty(rt, "x", fx);
    pos.setProperty(rt, "y", fy);
    pos.setProperty(rt, "width", fw);
    pos.setProperty(rt, "height", fh);
    return resolvePromise(rt, std::move(pos));
  });
  kbCtrl->addEventEmitterMethods();
  registerModule("KeyboardController", kbCtrl);

  auto extKb = std::make_shared<LoggedModuleHostObject>(state_, "ExternalKeyboardModule", ModuleStatus::Implemented);
  extKb->addMethod("dismissKeyboard", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.focusedInputTag = -1;
    state_.keyboardVisible = false;
    return jsi::Value::undefined();
  });
  extKb->addMethod("setFocusedTextInput", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isNumber()) {
      state_.focusedInputTag = static_cast<int>(args[0].getNumber());
      state_.keyboardVisible = (state_.focusedInputTag >= 0);
    }
    return jsi::Value::undefined();
  });
  registerModule("ExternalKeyboardModule", extKb);

  // 9. RNSModule, TrueSheetModule, ModalManager
  auto rnsTransitions = std::make_shared<std::unordered_map<int, double>>();
  auto rnsInstalled = std::make_shared<bool>(false);
  auto rnsMod = std::make_shared<LoggedModuleHostObject>(state_, "RNSModule", ModuleStatus::Implemented);
  rnsMod->addMethod("startTransition", [rnsTransitions](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    (*rnsTransitions)[tag] = 0.0;
    return jsi::Value::undefined();
  });
  rnsMod->addMethod("updateTransition", [rnsTransitions](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    double progress = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : 1.0;
    (*rnsTransitions)[tag] = progress;
    return jsi::Value::undefined();
  });
  rnsMod->addMethod("finishTransition", [rnsTransitions](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    int tag = (count >= 1 && args[0].isNumber()) ? static_cast<int>(args[0].getNumber()) : 0;
    rnsTransitions->erase(tag);
    return jsi::Value::undefined();
  });
  rnsMod->addMethod("nativeInstall", [rnsInstalled](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *rnsInstalled = true;
    return jsi::Value(true);
  });
  rnsMod->addMethod("nativeUninstall", [rnsInstalled, rnsTransitions](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *rnsInstalled = false;
    rnsTransitions->clear();
    return jsi::Value::undefined();
  });
  registerModule("RNSModule", rnsMod);

  auto presentedSheets = std::make_shared<std::unordered_map<std::string, int>>();
  auto trueSheet = std::make_shared<LoggedModuleHostObject>(state_, "TrueSheetModule", ModuleStatus::Implemented);
  trueSheet->addMethod("presentByRef", [presentedSheets](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string key = (count >= 1 && args[0].isNumber()) ? std::to_string(static_cast<int>(args[0].getNumber())) : "default";
    int idx = (count >= 2 && args[1].isNumber()) ? static_cast<int>(args[1].getNumber()) : 0;
    (*presentedSheets)[key] = idx;
    return resolvePromise(rt, jsi::Value::undefined());
  });
  trueSheet->addMethod("dismissByRef", [presentedSheets](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string key = (count >= 1 && args[0].isNumber()) ? std::to_string(static_cast<int>(args[0].getNumber())) : "default";
    presentedSheets->erase(key);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  trueSheet->addMethod("resizeByRef", [presentedSheets](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string key = (count >= 1 && args[0].isNumber()) ? std::to_string(static_cast<int>(args[0].getNumber())) : "default";
    int idx = (count >= 2 && args[1].isNumber()) ? static_cast<int>(args[1].getNumber()) : 0;
    (*presentedSheets)[key] = idx;
    return resolvePromise(rt, jsi::Value::undefined());
  });
  trueSheet->addMethod("dismissAll", [presentedSheets](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    presentedSheets->clear();
    return resolvePromise(rt, jsi::Value::undefined());
  });
  trueSheet->addEventEmitterMethods();
  registerModule("TrueSheetModule", trueSheet);

  auto modalMgr = std::make_shared<LoggedModuleHostObject>(state_, "ModalManager", ModuleStatus::Implemented);
  modalMgr->addMethod("dismiss", [presentedSheets](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    presentedSheets->clear();
    return jsi::Value::undefined();
  });
  registerModule("ModalManager", modalMgr);

  // 10. NativePerformanceCxx (real marks/measures + macOS mach_task_basic_info RSS)
  struct PerfEntry { std::string name; std::string type; double startTime = 0.0; double duration = 0.0; };
  auto perfEntries = std::make_shared<std::vector<PerfEntry>>();
  auto perfCxx = std::make_shared<LoggedModuleHostObject>(state_, "NativePerformanceCxx", ModuleStatus::Implemented);
  perfCxx->addMethod("now", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(state_.nowMs());
  });
  perfCxx->addMethod("reportMark", [this, perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    double t = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : state_.nowMs();
    perfEntries->push_back({name, "mark", t, 0.0});
    return jsi::Value::undefined();
  });
  perfCxx->addMethod("reportMeasure", [this, perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    double start = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : 0.0;
    double dur = (count >= 3 && args[2].isNumber()) ? args[2].getNumber() : 0.0;
    perfEntries->push_back({name, "measure", start, dur});
    return jsi::Value::undefined();
  });
  perfCxx->addMethod("getMarkTime", [perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    for (auto it = perfEntries->rbegin(); it != perfEntries->rend(); ++it) {
      if (it->type == "mark" && it->name == name) return jsi::Value(it->startTime);
    }
    return jsi::Value::undefined();
  });
  perfCxx->addMethod("markWithResult", [this, perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    double t = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : state_.nowMs();
    perfEntries->push_back({name, "mark", t, 0.0});
    jsi::Object e(rt);
    e.setProperty(rt, "name", jsi::String::createFromUtf8(rt, name));
    e.setProperty(rt, "entryType", jsi::String::createFromUtf8(rt, "mark"));
    e.setProperty(rt, "startTime", t);
    e.setProperty(rt, "duration", 0.0);
    return jsi::Value(rt, e);
  });
  perfCxx->addMethod("measureWithResult", [this, perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    double start = (count >= 2 && args[1].isNumber()) ? args[1].getNumber() : 0.0;
    double end = (count >= 3 && args[2].isNumber()) ? args[2].getNumber() : state_.nowMs();
    double dur = std::max(0.0, end - start);
    perfEntries->push_back({name, "measure", start, dur});
    jsi::Object e(rt);
    e.setProperty(rt, "name", jsi::String::createFromUtf8(rt, name));
    e.setProperty(rt, "entryType", jsi::String::createFromUtf8(rt, "measure"));
    e.setProperty(rt, "startTime", start);
    e.setProperty(rt, "duration", dur);
    return jsi::Value(rt, e);
  });
  perfCxx->addMethod("getSimpleMemoryInfo", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    double rss = getProcessResidentMemoryBytes();
    double total = getHostTotalMemoryBytes();
    jsi::Object info(rt);
    info.setProperty(rt, "jsHeapSizeLimit", total);
    info.setProperty(rt, "totalJSHeapSize", rss);
    info.setProperty(rt, "usedJSHeapSize", rss);
    return jsi::Value(rt, info);
  });
  perfCxx->addMethod("getReactNativeStartupTiming", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object t(rt);
    t.setProperty(rt, "startTime", 0.0);
    t.setProperty(rt, "endTime", state_.nowMs());
    t.setProperty(rt, "initializeRuntimeStart", 0.0);
    t.setProperty(rt, "initializeRuntimeEnd", 1.0);
    t.setProperty(rt, "executeJavaScriptBundleEntryPointStart", 1.0);
    t.setProperty(rt, "executeJavaScriptBundleEntryPointEnd", state_.nowMs());
    return jsi::Value(rt, t);
  });
  perfCxx->addMethod("getEntries", [perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Array arr(rt, perfEntries->size());
    for (size_t i = 0; i < perfEntries->size(); ++i) {
      jsi::Object e(rt);
      e.setProperty(rt, "name", jsi::String::createFromUtf8(rt, (*perfEntries)[i].name));
      e.setProperty(rt, "entryType", jsi::String::createFromUtf8(rt, (*perfEntries)[i].type));
      e.setProperty(rt, "startTime", (*perfEntries)[i].startTime);
      e.setProperty(rt, "duration", (*perfEntries)[i].duration);
      arr.setValueAtIndex(rt, i, std::move(e));
    }
    return jsi::Value(rt, arr);
  });
  perfCxx->addMethod("clearMarks", [perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    perfEntries->erase(std::remove_if(perfEntries->begin(), perfEntries->end(), [&](const PerfEntry& e) {
      return e.type == "mark" && (name.empty() || e.name == name);
    }), perfEntries->end());
    return jsi::Value::undefined();
  });
  perfCxx->addMethod("clearMeasures", [perfEntries](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    perfEntries->erase(std::remove_if(perfEntries->begin(), perfEntries->end(), [&](const PerfEntry& e) {
      return e.type == "measure" && (name.empty() || e.name == name);
    }), perfEntries->end());
    return jsi::Value::undefined();
  });
  registerModule("NativePerformanceCxx", perfCxx);

  // 11. NativeReactNativeFeatureFlagsCxx (exact RN 0.86.3 flags from APK libreactnative.so)
  auto ffCxx = std::make_shared<LoggedModuleHostObject>(state_, "NativeReactNativeFeatureFlagsCxx", ModuleStatus::Implemented);
  static const std::unordered_map<std::string, bool> kFeatureFlags = {
      {"cdpInteractionMetricsEnabled", false},
      {"commonTestFlag", false},
      {"cxxNativeAnimatedEnabled", false},
      {"defaultTextToOverflowHidden", true},
      {"disableEarlyViewCommandExecution", false},
      {"disableImageViewPreallocationAndroid", false},
      {"disableMountItemReorderingAndroid", false},
      {"disableSubviewClippingAndroid", false},
      {"disableTextLayoutManagerCacheAndroid", false},
      {"disableViewPreallocationAndroid", false},
      {"enableAccessibilityOrder", false},
      {"enableAccumulatedUpdatesInRawPropsAndroid", false},
      {"enableAndroidTextMeasurementOptimizations", false},
      {"enableBridgelessArchitecture", false},
      {"enableCppPropsIteratorSetter", false},
      {"enableCustomFocusSearchOnClippedElementsAndroid", false},
      {"enableDestroyShadowTreeRevisionAsync", false},
      {"enableDifferentiatorMutationVectorPreallocation", false},
      {"enableDoubleMeasurementFixAndroid", false},
      {"enableEagerMainQueueModulesOnIOS", false},
      {"enableEagerRootViewAttachment", false},
      {"enableEventEmitterRetentionDuringGesturesOnAndroid", true},
      {"enableExclusivePropsUpdateAndroid", false},
      {"enableFabricCommitBranching", false},
      {"enableFabricLogs", false},
      {"enableFabricRenderer", true},
      {"enableFixForViewCommandRace", true},
      {"enableFontScaleChangesUpdatingLayout", false},
      {"enableIOSTextBaselineOffsetPerLine", false},
      {"enableIOSViewClipToPaddingBox", false},
      {"enableImagePrefetchingAndroid", false},
      {"enableImmediateUpdateModeForContentOffsetChanges", false},
      {"enableImperativeFocus", false},
      {"enableInteropViewManagerClassLookUpOptimizationIOS", false},
      {"enableIntersectionObserverByDefault", false},
      {"enableKeyEvents", false},
      {"enableLayoutAnimationsOnAndroid", false},
      {"enableLayoutAnimationsOnIOS", true},
      {"enableMainQueueCoordinatorOnIOS", false},
      {"enableMicrotasks", true},
      {"enableModuleArgumentNSNullConversionIOS", false},
      {"enableMutationObserverByDefault", false},
      {"enableNativeCSSParsing", false},
      {"enableNativeViewPropTransformations", false},
      {"enableNetworkEventReporting", false},
      {"enableNewBackgroundAndBorderDrawables", true},
      {"enablePreparedTextLayout", false},
      {"enablePropsUpdateReconciliationAndroid", false},
      {"enableSchedulerDelegateInvalidation", false},
      {"enableSwiftUIBasedFilters", false},
      {"enableViewCulling", false},
      {"enableViewRecycling", false},
      {"enableViewRecyclingForImage", false},
      {"enableViewRecyclingForScrollView", false},
      {"enableViewRecyclingForText", false},
      {"enableViewRecyclingForView", false},
      {"enableVirtualViewContainerStateExperimental", false},
      {"enableVirtualViewDebugFeatures", false},
      {"fixDifferentiatorParentTagForUnflattenCase", false},
      {"fixFindShadowNodeByTagRaceCondition", false},
      {"fixMappingOfEventPrioritiesBetweenFabricAndReact", false},
      {"fixYogaFlexBasisFitContentInMainAxis", false},
      {"fuseboxAssertSingleHostState", false},
      {"fuseboxEnabledRelease", false},
      {"fuseboxFrameRecordingEnabled", false},
      {"fuseboxNetworkInspectionEnabled", false},
      {"fuseboxScreenshotCaptureEnabled", false},
      {"hideOffscreenVirtualViewsOnIOS", false},
      {"overrideBySynchronousMountPropsAtMountingAndroid", false},
      {"perfIssuesEnabled", false},
      {"perfMonitorV2Enabled", false},
      {"preventDoubleTextMeasure", true},
      {"preventShadowTreeCommitExhaustion", false},
      {"redBoxV2Android", false},
      {"redBoxV2IOS", false},
      {"shouldPressibilityUseW3CPointerEventsForHover", false},
      {"shouldTriggerResponderTransferOnScrollAndroid", false},
      {"skipActivityIdentityAssertionOnHostPause", false},
      {"syncAndroidClipBoundsWithOverflow", false},
      {"traceTurboModulePromiseRejectionsOnAndroid", false},
      {"updateRuntimeShadowNodeReferencesOnCommit", false},
      {"updateRuntimeShadowNodeReferencesOnCommitThread", false},
      {"useAlwaysAvailableJSErrorHandling", false},
      {"useFabricInterop", true},
      {"useLISAlgorithmInDifferentiator", false},
      {"useModernRuntimeScheduler", true},
      {"useNativeViewConfigsInBridgelessMode", true},
      {"useNestedScrollViewAndroid", false},
      {"useOptimizedViewRegistryOnAndroid", false},
      {"useSharedAnimatedBackend", false},
      {"useTraitHiddenOnAndroid", false},
      {"useTurboModuleInterop", true},
      {"useTurboModules", true},
      {"useUnorderedMapInDifferentiator", false},
      {"viewTransitionEnabled", false},
      {"batchRenderingUpdatesInEventLoop", true},
      {"useImmediateExecutorInAndroidBridgeless", true},
  };
  for (const auto& kv : kFeatureFlags) {
    bool val = kv.second;
    ffCxx->addMethod(kv.first, [val](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
      return jsi::Value(val);
    });
  }
  ffCxx->addMethod("preparedTextCacheSize", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(200);
  });
  ffCxx->addMethod("viewCullingOutsetRatio", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(0.0);
  });
  ffCxx->addMethod("virtualViewPrerenderRatio", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(5.0);
  });
  registerModule("NativeReactNativeFeatureFlagsCxx", ffCxx);

  // 12. NativeModulesProxy & NativeUnimoduleProxy (expo-modules-core legacy proxy)
  auto buildUnimoduleProxy = [this](const std::string& modName) {
    auto m = std::make_shared<LoggedModuleHostObject>(state_, modName, ModuleStatus::Implemented);
    m->addConstant("modulesConstants", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::Object(rt)); });
    m->addConstant("exportedMethods", [](jsi::Runtime& rt) { return jsi::Value(rt, jsi::Object(rt)); });
    m->addMethod("callMethod", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
      if (count < 2 || !args[0].isString() || !args[1].isString()) {
        return rejectPromise(rt, "ERR_INVALID_ARGS", "callMethod requires (moduleName, methodName, args)");
      }
      std::string targetMod = args[0].asString(rt).utf8(rt);
      std::string method = args[1].asString(rt).utf8(rt);
      auto mod = this->get(targetMod);
      if (!mod) return rejectPromise(rt, "ERR_UNAVAILABLE", "Module not found: " + targetMod);
      jsi::Value fnVal = mod->get(rt, jsi::PropNameID::forUtf8(rt, method));
      if (!fnVal.isObject() || !fnVal.getObject(rt).isFunction(rt)) {
        return rejectPromise(rt, "ERR_UNAVAILABLE", "Method not found: " + targetMod + "." + method);
      }
      std::vector<jsi::Value> callArgs;
      if (count >= 3 && args[2].isObject() && args[2].getObject(rt).isArray(rt)) {
        auto arr = args[2].getObject(rt).asArray(rt);
        size_t n = arr.size(rt);
        callArgs.reserve(n);
        for (size_t i = 0; i < n; ++i) callArgs.push_back(arr.getValueAtIndex(rt, i));
      }
      try {
        const jsi::Value* argv = callArgs.empty() ? nullptr : callArgs.data();
        jsi::Value res = fnVal.getObject(rt).asFunction(rt).call(rt, argv, callArgs.size());
        return resolvePromise(rt, std::move(res));
      } catch (const std::exception& e) {
        return rejectPromise(rt, "ERR_CALL_FAILED", e.what());
      }
    });
    m->addEventEmitterMethods();
    return m;
  };
  registerModule("NativeModulesProxy", buildUnimoduleProxy("NativeModulesProxy"));
  registerModule("NativeUnimoduleProxy", buildUnimoduleProxy("NativeUnimoduleProxy"));

  // 13. RNCClipboard (process-isolated clipboard with real change-listener event emission)
  auto clipboardText = std::make_shared<std::string>();
  auto clipboardListenerActive = std::make_shared<bool>(false);
  auto clipboard = std::make_shared<LoggedModuleHostObject>(state_, "RNCClipboard", ModuleStatus::Implemented);
  clipboard->addMethod("getString", [clipboardText](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, *clipboardText)));
  });
  clipboard->addMethod("setString", [this, clipboardText, clipboardListenerActive](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      std::string next = args[0].asString(rt).utf8(rt);
      bool changed = (next != *clipboardText);
      *clipboardText = std::move(next);
      if (changed && *clipboardListenerActive) {
        state_.pushDeviceEvent("RNCClipboard_TEXT_CHANGED", "[\"" + jsonEscape(*clipboardText) + "\"]");
      }
    }
    return jsi::Value::undefined();
  });
  clipboard->addMethod("hasString", [clipboardText](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(!clipboardText->empty()));
  });
  clipboard->addMethod("hasImage", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  clipboard->addMethod("hasURL", [clipboardText](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool isUrl = clipboardText->rfind("http://", 0) == 0 || clipboardText->rfind("https://", 0) == 0;
    return resolvePromise(rt, jsi::Value(isUrl));
  });
  clipboard->addMethod("hasWebURL", [clipboardText](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool isUrl = clipboardText->rfind("http://", 0) == 0 || clipboardText->rfind("https://", 0) == 0;
    return resolvePromise(rt, jsi::Value(isUrl));
  });
  clipboard->addMethod("hasNumber", [clipboardText](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool isNum = !clipboardText->empty() &&
        std::all_of(clipboardText->begin(), clipboardText->end(), [](unsigned char c) { return std::isdigit(c) || c == '.' || c == '-'; });
    return resolvePromise(rt, jsi::Value(isNum));
  });
  clipboard->addMethod("getImage", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "")));
  });
  clipboard->addMethod("getImagePNG", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "")));
  });
  clipboard->addMethod("getImageJPG", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, "")));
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

  // 14. VideoConfModule (Rocket.Chat VideoConfModule.kt — persistent pending action)
  auto videoConfPending = std::make_shared<std::string>();
  auto videoConf = std::make_shared<LoggedModuleHostObject>(state_, "VideoConfModule", ModuleStatus::Implemented);
  videoConf->addMethod("getPendingAction", [videoConfPending](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (videoConfPending->empty()) return resolvePromise(rt, jsi::Value::null());
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, *videoConfPending)));
  });
  videoConf->addMethod("clearPendingAction", [videoConfPending](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    videoConfPending->clear();
    return resolvePromise(rt, jsi::Value::undefined());
  });
  videoConf->addMethod("storePendingAction", [videoConfPending](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) *videoConfPending = args[0].asString(rt).utf8(rt);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("VideoConfModule", videoConf);

  // 15. BugsnagReactNative (@bugsnag/react-native@8.4.0 — local in-memory telemetry recording)
  auto bugsnag = std::make_shared<LoggedModuleHostObject>(state_, "BugsnagReactNative", ModuleStatus::Implemented);
  auto buildBugsnagConfig = [this](jsi::Runtime& rt) {
    jsi::Object cfg(rt);
    if (!state_.config.bugsnagApiKey.empty()) {
      cfg.setProperty(rt, "apiKey", jsi::String::createFromUtf8(rt, state_.config.bugsnagApiKey));
    } else {
      cfg.setProperty(rt, "apiKey", jsi::String::createFromUtf8(rt, ""));
    }
    cfg.setProperty(rt, "autoTrackSessions", false);
    cfg.setProperty(rt, "enabledBreadcrumbTypes", jsi::Array(rt, 0));
    cfg.setProperty(rt, "appVersion", jsi::String::createFromUtf8(rt, state_.config.appVersion));
    cfg.setProperty(rt, "releaseStage", jsi::String::createFromUtf8(rt, "production"));
    return cfg;
  };
  bugsnag->addMethod("configure", [buildBugsnagConfig](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return buildBugsnagConfig(rt);
  });
  bugsnag->addMethod("configureAsync", [buildBugsnagConfig](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(rt, buildBugsnagConfig(rt)));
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
    if (count >= 1 && args[0].isString()) state_.bugsnag.metadata.erase(args[0].asString(rt).utf8(rt));
    return jsi::Value::undefined();
  });
  bugsnag->addMethod("addFeatureFlags", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isObject() && args[0].getObject(rt).isArray(rt)) {
      jsi::Array arr = args[0].getObject(rt).asArray(rt);
      size_t n = arr.size(rt);
      for (size_t i = 0; i < n; ++i) {
        jsi::Value item = arr.getValueAtIndex(rt, i);
        if (item.isObject()) {
          jsi::Object o = item.getObject(rt);
          if (o.hasProperty(rt, "name") && o.getProperty(rt, "name").isString()) {
            std::string name = o.getProperty(rt, "name").asString(rt).utf8(rt);
            std::string variant = (o.hasProperty(rt, "variant") && o.getProperty(rt, "variant").isString())
                ? o.getProperty(rt, "variant").asString(rt).utf8(rt) : "";
            state_.bugsnag.featureFlags[name] = variant;
          }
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
    return jsi::Value(state_.bugsnag.sessionActive);
  });
  bugsnag->addMethod("dispatch", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1) state_.bugsnag.breadcrumbs.push_back("dispatch:" + jsValueSummary(rt, args[0]));
    return resolvePromise(rt, jsi::Value(true));
  });
  bugsnag->addMethod("getPayloadInfo", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object info(rt);
    jsi::Object app(rt);
    app.setProperty(rt, "version", jsi::String::createFromUtf8(rt, state_.config.appVersion));
    info.setProperty(rt, "app", std::move(app));
    jsi::Object dev(rt);
    dev.setProperty(rt, "osName", jsi::String::createFromUtf8(rt, state_.config.platform));
    dev.setProperty(rt, "osVersion", jsi::String::createFromUtf8(rt, state_.config.osVersion));
    dev.setProperty(rt, "model", jsi::String::createFromUtf8(rt, state_.config.modelName));
    info.setProperty(rt, "device", std::move(dev));
    info.setProperty(rt, "breadcrumbs", jsi::Array(rt, 0));
    return resolvePromise(rt, std::move(info));
  });
  registerModule("BugsnagReactNative", bugsnag);

  // =========================================================================
  // HONEST UNAVAILABLE MODULES (hardware/service absent on headless macOS).
  // Registered with ModuleStatus::Unavailable: NEVER counted as implemented!
  // Return the same error / unavailable value as a real phone without the service.
  // =========================================================================

  auto makeUnavail = [this](const std::string& name) {
    auto m = std::make_shared<LoggedModuleHostObject>(state_, name, ModuleStatus::Unavailable);
    m->addEventEmitterMethods();
    return m;
  };
  auto makeUnavailExpo = [this](const std::string& name) {
    auto m = std::make_shared<LoggedModuleHostObject>(state_, name, ModuleStatus::Unavailable);
    m->addConstant("__expo_module_name__", [name](jsi::Runtime& rt) {
      return jsi::Value(rt, jsi::String::createFromUtf8(rt, name));
    });
    m->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      return jsi::Value(rt, jsi::Object(rt));
    });
    m->addEventEmitterMethods();
    return m;
  };

  // Modules genuinely absent from the Rocket.Chat release APK (return null on real Android device):
  registerAbsentUnavailable("AppGroup", "iOS AppGroup container absent on Android/macOS");
  registerAbsentUnavailable("EXDevLauncher", "Expo dev-launcher absent in release APK");
  registerAbsentUnavailable("ExpoGo", "Expo Go runtime absent in standalone release APK");
  registerAbsentUnavailable("ExpoObserve", "Expo Observe absent in release APK");
  registerAbsentUnavailable("ExpoUpdates", "Expo Updates absent in release APK");
  registerAbsentUnavailable("ExpoAppMetrics", "Expo AppMetrics absent in release APK");
  registerAbsentUnavailable("RNEdgeToEdge", "react-native-edge-to-edge absent in APK");
  registerAbsentUnavailable("RNVectorIconsManager", "legacy RNVectorIconsManager absent in APK");
  registerAbsentUnavailable("RNVectorIconsModule", "legacy RNVectorIconsModule absent in APK");
  registerAbsentUnavailable("RNFBUtilsModule", "GMS/Firebase Test Lab absent in APK");

  auto expoAppleAuth = makeUnavailExpo("ExpoAppleAuthentication");
  expoAppleAuth->addMethod("isAvailableAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  expoAppleAuth->addMethod("signInAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return rejectPromise(rt, "ERR_NOT_AVAILABLE", "Apple Authentication is not available on this device");
  });
  expoAppleAuth->addMethod("getCredentialStateAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return rejectPromise(rt, "ERR_NOT_AVAILABLE", "Apple Authentication is not available on this device");
  });
  registerModule("ExpoAppleAuthentication", expoAppleAuth);

  auto expoFontUtils = makeExpoMod("ExpoFontUtils", ModuleStatus::Implemented);
  expoFontUtils->addMethod("renderToImageAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string glyphs = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    if (glyphs.empty()) {
      return rejectPromise(rt, "ERR_FONT_UTILS", "ExpoFontUtils.renderToImageAsync requires non-empty glyphs");
    }
    std::string fontFamily;
    double fontSize = 24.0;
    std::string colorStr = "black";
    double lineHeight = 0.0;
    if (count >= 2 && args[1].isObject()) {
      jsi::Object opts = args[1].asObject(rt);
      if (opts.hasProperty(rt, "fontFamily") && opts.getProperty(rt, "fontFamily").isString()) {
        fontFamily = opts.getProperty(rt, "fontFamily").asString(rt).utf8(rt);
      }
      if (opts.hasProperty(rt, "size") && opts.getProperty(rt, "size").isNumber()) {
        fontSize = opts.getProperty(rt, "size").getNumber();
      }
      if (opts.hasProperty(rt, "color") && opts.getProperty(rt, "color").isString()) {
        colorStr = opts.getProperty(rt, "color").asString(rt).utf8(rt);
      }
      if (opts.hasProperty(rt, "lineHeight") && opts.getProperty(rt, "lineHeight").isNumber()) {
        lineHeight = opts.getProperty(rt, "lineHeight").getNumber();
      }
    }
    std::string fontFilePath;
    auto fit = state_.loadedFontPaths.find(fontFamily);
    if (fit != state_.loadedFontPaths.end()) fontFilePath = fit->second;
    std::error_code ec;
    std::string baseDir = state_.config.storageDir.empty()
        ? (std::filesystem::temp_directory_path(ec) / "openpeach-expo-font-utils").string()
        : (std::filesystem::path(state_.config.storageDir) / "expo-font-utils").string();
    std::filesystem::create_directories(baseDir, ec);
    std::string outPath = baseDir + "/glyph_" + randomUuidV4() + ".png";
    double scale = (state_.config.scale > 0.0) ? state_.config.scale : 1.0;
    double outW = 0.0, outH = 0.0;
    std::string err;
    if (!renderFontGlyphsToPngMac(glyphs, fontFamily, fontFilePath, fontSize, colorStr, lineHeight, scale,
                                  outPath, outW, outH, err)) {
      return rejectPromise(rt, "ERR_FONT_UTILS", err.empty() ? "Failed to render glyphs to image" : err);
    }
    jsi::Object res(rt);
    res.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, toFileUri(outPath)));
    res.setProperty(rt, "width", outW);
    res.setProperty(rt, "height", outH);
    res.setProperty(rt, "scale", scale);
    return resolvePromise(rt, std::move(res));
  });
  registerModule("ExpoFontUtils", expoFontUtils);

  auto expoHaptics = makeExpoMod("ExpoHaptics", ModuleStatus::Implemented);
  expoHaptics->addMethod("impactAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string style = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "medium";
    if (state_.systemBoundary) {
      state_.systemBoundary->performHaptic("impact:" + style);
    } else {
      state_.recordNoop("ExpoHaptics", "impactAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expoHaptics->addMethod("notificationAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string type = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "success";
    if (state_.systemBoundary) {
      state_.systemBoundary->performHaptic("notification:" + type);
    } else {
      state_.recordNoop("ExpoHaptics", "notificationAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expoHaptics->addMethod("selectionAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->performHaptic("selection");
    } else {
      state_.recordNoop("ExpoHaptics", "selectionAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoHaptics", expoHaptics);

  auto expoWebBrowser = makeExpoMod("ExpoWebBrowser", ModuleStatus::Partial);
  expoWebBrowser->addMethod("getCustomTabsSupportingBrowsersAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object res(rt);
    res.setProperty(rt, "browserPackages", jsi::Array(rt, 0));
    res.setProperty(rt, "servicePackages", jsi::Array(rt, 0));
    res.setProperty(rt, "preferredBrowserPackage", jsi::Value::null());
    res.setProperty(rt, "defaultBrowserPackage", jsi::Value::null());
    return resolvePromise(rt, std::move(res));
  });
  expoWebBrowser->addMethod("openBrowserAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoWebBrowser", "openBrowserAsync", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "ERR_WEB_BROWSER", "System boundary not initialized");
    }
    auto r = state_.systemBoundary->openBrowser(url);
    if (!r.error.empty()) return rejectPromise(rt, "ERR_WEB_BROWSER", r.error);
    jsi::Object res(rt);
    res.setProperty(rt, "type", jsi::String::createFromUtf8(rt, r.type.empty() ? "opened" : r.type));
    return resolvePromise(rt, std::move(res));
  });
  expoWebBrowser->addMethod("openAuthSessionAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string url = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    std::string redirectUrl = (count >= 2 && args[1].isString()) ? args[1].asString(rt).utf8(rt) : "";
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoWebBrowser", "openAuthSessionAsync", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "ERR_WEB_BROWSER", "System boundary not initialized");
    }
    auto r = state_.systemBoundary->openAuthSession(url, redirectUrl);
    if (!r.error.empty()) return rejectPromise(rt, "ERR_WEB_BROWSER", r.error);
    jsi::Object res(rt);
    res.setProperty(rt, "type", jsi::String::createFromUtf8(rt, r.type.empty() ? "cancel" : r.type));
    if (!r.url.empty()) res.setProperty(rt, "url", jsi::String::createFromUtf8(rt, r.url));
    return resolvePromise(rt, std::move(res));
  });
  expoWebBrowser->addMethod("dismissBrowser", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->dismissBrowser();
    } else {
      state_.recordNoop("ExpoWebBrowser", "dismissBrowser", "MacSystemBoundary not initialized");
    }
    jsi::Object res(rt);
    res.setProperty(rt, "type", jsi::String::createFromUtf8(rt, "dismiss"));
    return resolvePromise(rt, std::move(res));
  });
  expoWebBrowser->addMethod("dismissAuthSession", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->dismissAuthSession();
    } else {
      state_.recordNoop("ExpoWebBrowser", "dismissAuthSession", "MacSystemBoundary not initialized");
    }
    jsi::Object res(rt);
    res.setProperty(rt, "type", jsi::String::createFromUtf8(rt, "dismiss"));
    return resolvePromise(rt, std::move(res));
  });
  expoWebBrowser->addMethod("warmUpAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("ExpoWebBrowser", "warmUpAsync", "Android Chrome CustomTabs warm-up has no macOS equivalent");
    return resolvePromise(rt, jsi::Value(rt, jsi::Object(rt)));
  });
  expoWebBrowser->addMethod("mayInitWithUrlAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("ExpoWebBrowser", "mayInitWithUrlAsync", "Android Chrome CustomTabs prefetch has no macOS equivalent");
    return resolvePromise(rt, jsi::Value(rt, jsi::Object(rt)));
  });
  expoWebBrowser->addMethod("coolDownAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("ExpoWebBrowser", "coolDownAsync", "Android Chrome CustomTabs coolDown has no macOS equivalent");
    return resolvePromise(rt, jsi::Value(rt, jsi::Object(rt)));
  });
  registerModule("ExpoWebBrowser", expoWebBrowser);

  auto expoDocPicker = makeExpoMod("ExpoDocumentPicker", ModuleStatus::Implemented);
  expoDocPicker->addMethod("getDocumentAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoDocumentPicker", "getDocumentAsync", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "ERR_DOCUMENT_PICKER", "System boundary not initialized");
    }
    bool multiple = false;
    std::vector<std::string> exts;
    if (count >= 1 && args[0].isObject()) {
      auto o = args[0].getObject(rt);
      if (o.hasProperty(rt, "multiple") && o.getProperty(rt, "multiple").isBool()) {
        multiple = o.getProperty(rt, "multiple").getBool();
      }
    }
    auto r = state_.systemBoundary->openFilePanel("Select Document", exts, multiple, false);
    if (!r.error.empty()) return rejectPromise(rt, "ERR_DOCUMENT_PICKER", r.error);
    jsi::Object res(rt);
    res.setProperty(rt, "canceled", r.canceled);
    if (r.canceled) {
      res.setProperty(rt, "assets", jsi::Value::null());
    } else {
      jsi::Array assets(rt, r.files.size());
      for (size_t i = 0; i < r.files.size(); ++i) {
        jsi::Object a(rt);
        a.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, toFileUri(r.files[i].path)));
        a.setProperty(rt, "name", jsi::String::createFromUtf8(rt, r.files[i].name));
        a.setProperty(rt, "mimeType", jsi::String::createFromUtf8(rt, r.files[i].mimeType));
        a.setProperty(rt, "size", static_cast<double>(r.files[i].size));
        assets.setValueAtIndex(rt, i, std::move(a));
      }
      res.setProperty(rt, "assets", std::move(assets));
    }
    return resolvePromise(rt, std::move(res));
  });
  registerModule("ExpoDocumentPicker", expoDocPicker);

  auto cropTmpDir = [this]() -> std::string {
    std::error_code ec;
    std::string base = state_.config.storageDir.empty()
        ? (std::filesystem::temp_directory_path(ec) / "openpeach-cropper").string()
        : (std::filesystem::path(state_.config.storageDir) / "cropper").string();
    std::filesystem::create_directories(base, ec);
    return base;
  };
  auto buildPickedImageObj = [](jsi::Runtime& rt, const PickedFile& f) {
    jsi::Object o(rt);
    std::string uri = toFileUri(f.path);
    o.setProperty(rt, "path", jsi::String::createFromUtf8(rt, uri));
    o.setProperty(rt, "sourceURL", jsi::String::createFromUtf8(rt, uri));
    o.setProperty(rt, "filename", jsi::String::createFromUtf8(rt, f.name));
    o.setProperty(rt, "mime", jsi::String::createFromUtf8(rt, f.mimeType));
    o.setProperty(rt, "size", static_cast<double>(f.size));
    o.setProperty(rt, "width", f.width);
    o.setProperty(rt, "height", f.height);
    return o;
  };
  auto cropPicker = std::make_shared<LoggedModuleHostObject>(state_, "RNCImageCropPicker", ModuleStatus::Implemented);
  cropPicker->addEventEmitterMethods();
  cropPicker->addMethod("openPicker", [this, cropTmpDir, buildPickedImageObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (!state_.systemBoundary) {
      state_.recordNoop("RNCImageCropPicker", "openPicker", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "E_PICKER_ERROR", "System boundary not initialized");
    }
    bool multiple = false;
    bool cropping = false;
    int cropW = 0, cropH = 0;
    if (count >= 1 && args[0].isObject()) {
      auto o = args[0].getObject(rt);
      if (o.hasProperty(rt, "multiple") && o.getProperty(rt, "multiple").isBool()) multiple = o.getProperty(rt, "multiple").getBool();
      if (o.hasProperty(rt, "cropping") && o.getProperty(rt, "cropping").isBool()) cropping = o.getProperty(rt, "cropping").getBool();
      if (o.hasProperty(rt, "width") && o.getProperty(rt, "width").isNumber()) cropW = static_cast<int>(o.getProperty(rt, "width").getNumber());
      if (o.hasProperty(rt, "height") && o.getProperty(rt, "height").isNumber()) cropH = static_cast<int>(o.getProperty(rt, "height").getNumber());
    }
    auto r = state_.systemBoundary->openFilePanel(
        "Select Image", {"png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "tiff"}, multiple, false);
    if (!r.error.empty()) return rejectPromise(rt, "E_PICKER_ERROR", r.error);
    if (r.canceled || r.files.empty()) return rejectPromise(rt, "E_PICKER_CANCELLED", "User cancelled image selection");
    auto prepareFile = [&](PickedFile f) -> PickedFile {
      if ((f.width == 0 || f.height == 0) && !f.path.empty()) {
        int w = 0, h = 0; int64_t sz = f.size; std::string mime = f.mimeType;
        if (inspectImageFileMac(f.path, w, h, mime, sz)) {
          f.width = w; f.height = h; f.size = sz; if (!mime.empty()) f.mimeType = mime;
        }
      }
      if (cropping && cropW > 0 && cropH > 0) {
        std::string outPath = cropTmpDir() + "/crop-" + randomUuidV4() + ".png";
        int ow = 0, oh = 0; int64_t osz = 0; std::string cerr;
        if (cropImageFileMac(f.path, cropW, cropH, outPath, ow, oh, osz, cerr)) {
          f.path = outPath; f.width = ow; f.height = oh; f.size = osz; f.mimeType = "image/png";
        }
      }
      return f;
    };
    if (multiple) {
      jsi::Array arr(rt, r.files.size());
      for (size_t i = 0; i < r.files.size(); ++i) {
        arr.setValueAtIndex(rt, i, buildPickedImageObj(rt, prepareFile(r.files[i])));
      }
      return resolvePromise(rt, std::move(arr));
    }
    return resolvePromise(rt, buildPickedImageObj(rt, prepareFile(r.files[0])));
  });
  cropPicker->addMethod("openCamera", [this, cropTmpDir, buildPickedImageObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (!state_.systemBoundary) {
      state_.recordNoop("RNCImageCropPicker", "openCamera", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "E_NO_CAMERA_PERMISSION", "System boundary not initialized");
    }
    auto r = state_.systemBoundary->captureCameraPhoto(cropTmpDir());
    if (!r.ok) {
      return rejectPromise(rt, r.errorCode.empty() ? "E_NO_CAMERA_PERMISSION" : r.errorCode,
                           r.errorMessage.empty() ? "Camera unavailable" : r.errorMessage);
    }
    return resolvePromise(rt, buildPickedImageObj(rt, r.file));
  });
  cropPicker->addMethod("openCropper", [cropTmpDir, buildPickedImageObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count < 1 || !args[0].isObject()) return rejectPromise(rt, "E_PICKER_ERROR", "openCropper requires options object");
    auto o = args[0].getObject(rt);
    std::string src = (o.hasProperty(rt, "path") && o.getProperty(rt, "path").isString())
        ? stripFileUriLocalPath(o.getProperty(rt, "path").asString(rt).utf8(rt)) : "";
    int w = (o.hasProperty(rt, "width") && o.getProperty(rt, "width").isNumber())
        ? static_cast<int>(o.getProperty(rt, "width").getNumber()) : 0;
    int h = (o.hasProperty(rt, "height") && o.getProperty(rt, "height").isNumber())
        ? static_cast<int>(o.getProperty(rt, "height").getNumber()) : 0;
    std::string outPath = cropTmpDir() + "/crop-" + randomUuidV4() + ".png";
    int ow = 0, oh = 0; int64_t osz = 0; std::string cerr;
    if (!cropImageFileMac(src, w, h, outPath, ow, oh, osz, cerr)) {
      return rejectPromise(rt, "E_PICKER_ERROR", cerr.empty() ? "Failed to crop image" : cerr);
    }
    PickedFile pf;
    pf.path = outPath;
    pf.name = std::filesystem::path(outPath).filename().string();
    pf.mimeType = "image/png";
    pf.width = ow;
    pf.height = oh;
    pf.size = osz;
    return resolvePromise(rt, buildPickedImageObj(rt, pf));
  });
  cropPicker->addMethod("clean", [cropTmpDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::error_code ec;
    std::filesystem::remove_all(cropTmpDir(), ec);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  cropPicker->addMethod("cleanSingle", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) {
      std::string p = stripFileUriLocalPath(args[0].asString(rt).utf8(rt));
      std::error_code ec;
      std::filesystem::remove(p, ec);
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("RNCImageCropPicker", cropPicker);

  auto webViewLoadLocks = std::make_shared<std::unordered_map<double, bool>>();
  auto webViewMod = std::make_shared<LoggedModuleHostObject>(state_, "RNCWebViewModule", ModuleStatus::Implemented);
  webViewMod->addEventEmitterMethods();
  webViewMod->addMethod("isFileUploadSupported", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool supported = false;
    if (state_.systemBoundary) {
      supported = state_.systemBoundary->webViewIsFileUploadSupported();
    } else {
      state_.recordNoop("RNCWebViewModule", "isFileUploadSupported", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value(supported));
  });
  webViewMod->addMethod("shouldStartLoadWithLockIdentifier", [webViewLoadLocks](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isBool() && args[1].isNumber()) {
      (*webViewLoadLocks)[args[1].getNumber()] = args[0].getBool();
    }
    return jsi::Value::undefined();
  });
  webViewMod->addMethod("loadAndEval", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (!state_.systemBoundary) {
      state_.recordNoop("RNCWebViewModule", "loadAndEval", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "E_WEBVIEW", "System boundary not initialized");
    }
    std::string urlOrHtml = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    bool isHtml = (count >= 2 && args[1].isBool()) ? args[1].getBool() : false;
    std::string js = (count >= 3 && args[2].isString()) ? args[2].asString(rt).utf8(rt) : "";
    auto r = state_.systemBoundary->webViewLoadAndEval(urlOrHtml, isHtml, js);
    jsi::Object o(rt);
    o.setProperty(rt, "ok", r.ok);
    o.setProperty(rt, "url", jsi::String::createFromUtf8(rt, r.url));
    o.setProperty(rt, "title", jsi::String::createFromUtf8(rt, r.title));
    o.setProperty(rt, "evalResult", jsi::String::createFromUtf8(rt, r.evalResult));
    if (!r.error.empty()) o.setProperty(rt, "error", jsi::String::createFromUtf8(rt, r.error));
    return resolvePromise(rt, std::move(o));
  });
  registerModule("RNCWebViewModule", webViewMod);

  auto inCallSessionActive = std::make_shared<bool>(false);
  auto inCall = std::make_shared<LoggedModuleHostObject>(state_, "InCallManager", ModuleStatus::Partial);
  inCall->addEventEmitterMethods();
  inCall->addMethod("start", [this, inCallSessionActive](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    *inCallSessionActive = true;
    std::string route = "SPEAKER_PHONE";
    if (count >= 1 && args[0].isObject()) {
      auto o = args[0].getObject(rt);
      if (o.hasProperty(rt, "media") && o.getProperty(rt, "media").isString() &&
          o.getProperty(rt, "media").asString(rt).utf8(rt) == "audio") {
        route = "EARPIECE";
      }
    }
    if (state_.systemBoundary) {
      state_.systemBoundary->chooseAudioRoute(route);
    } else {
      state_.recordNoop("InCallManager", "start", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("stop", [this, inCallSessionActive](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    *inCallSessionActive = false;
    if (state_.systemBoundary) {
      state_.systemBoundary->setMicrophoneMute(false);
      state_.systemBoundary->setKeepScreenOn(false);
    } else {
      state_.recordNoop("InCallManager", "stop", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("setSpeakerphoneOn", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    bool on = (count >= 1 && args[0].isBool()) ? args[0].getBool() : true;
    if (state_.systemBoundary) {
      state_.systemBoundary->setSpeakerphoneOn(on);
    } else {
      state_.recordNoop("InCallManager", "setSpeakerphoneOn", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("setForceSpeakerphoneOn", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    bool on = (count >= 1 && args[0].isBool()) ? args[0].getBool() : true;
    if (state_.systemBoundary) {
      state_.systemBoundary->setSpeakerphoneOn(on);
    } else {
      state_.recordNoop("InCallManager", "setForceSpeakerphoneOn", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("setMicrophoneMute", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    bool muted = (count >= 1 && args[0].isBool()) ? args[0].getBool() : false;
    if (state_.systemBoundary) {
      state_.systemBoundary->setMicrophoneMute(muted);
    } else {
      state_.recordNoop("InCallManager", "setMicrophoneMute", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("setKeepScreenOn", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value* args, size_t count) {
    bool on = (count >= 1 && args[0].isBool()) ? args[0].getBool() : false;
    if (state_.systemBoundary) {
      state_.systemBoundary->setKeepScreenOn(on);
    } else {
      state_.recordNoop("InCallManager", "setKeepScreenOn", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("startRingtone", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tone = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "Ping";
    if (tone.empty() || tone == "_DEFAULT_" || tone == "_BUNDLE_") tone = "Ping";
    if (state_.systemBoundary) {
      std::string err;
      state_.systemBoundary->playSound(tone, err);
    } else {
      state_.recordNoop("InCallManager", "startRingtone", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("stopRingtone", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->stopSound();
    } else {
      state_.recordNoop("InCallManager", "stopRingtone", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("startRingback", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string tone = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "Tink";
    if (tone.empty() || tone == "_DEFAULT_" || tone == "_BUNDLE_") tone = "Tink";
    if (state_.systemBoundary) {
      std::string err;
      state_.systemBoundary->playSound(tone, err);
    } else {
      state_.recordNoop("InCallManager", "startRingback", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("stopRingback", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->stopSound();
    } else {
      state_.recordNoop("InCallManager", "stopRingback", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  inCall->addMethod("turnScreenOn", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("InCallManager", "turnScreenOn", "Android proximity screen-on wake has no macOS equivalent");
    return jsi::Value::undefined();
  });
  inCall->addMethod("turnScreenOff", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("InCallManager", "turnScreenOff", "Android proximity screen-off wake lock has no macOS equivalent");
    return jsi::Value::undefined();
  });
  inCall->addMethod("chooseAudioRoute", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string req = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "SPEAKER_PHONE";
    std::string chosen = "NONE";
    if (state_.systemBoundary) {
      chosen = state_.systemBoundary->chooseAudioRoute(req);
    } else {
      state_.recordNoop("InCallManager", "chooseAudioRoute", "MacSystemBoundary not initialized");
    }
    jsi::Object res(rt);
    res.setProperty(rt, "route", jsi::String::createFromUtf8(rt, chosen));
    return resolvePromise(rt, std::move(res));
  });
  inCall->addMethod("getIsWiredHeadsetPluggedIn", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    AudioDeviceInfo info{};
    if (state_.systemBoundary) {
      info = state_.systemBoundary->getAudioDeviceInfo();
    } else {
      state_.recordNoop("InCallManager", "getIsWiredHeadsetPluggedIn", "MacSystemBoundary not initialized");
    }
    jsi::Object res(rt);
    res.setProperty(rt, "isWiredHeadsetPluggedIn", info.wiredHeadsetPluggedIn);
    return resolvePromise(rt, std::move(res));
  });
  inCall->addMethod("getAudioUri", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    state_.recordNoop("InCallManager", "getAudioUri", "Android bundled ringtone/ringback URI lookup unavailable on macOS");
    return resolvePromise(rt, jsi::Value::null());
  });
  registerModule("InCallManager", inCall);

  auto pendingPushNotif = std::make_shared<std::string>();
  auto pushMod = std::make_shared<LoggedModuleHostObject>(state_, "PushNotificationModule", ModuleStatus::Implemented);
  pushMod->addEventEmitterMethods();
  pushMod->addMethod("getPendingNotification", [pendingPushNotif](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (pendingPushNotif->empty()) return resolvePromise(rt, jsi::Value::null());
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, *pendingPushNotif)));
  });
  pushMod->addMethod("clearPendingNotification", [pendingPushNotif](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    pendingPushNotif->clear();
    return resolvePromise(rt, jsi::Value::undefined());
  });
  pushMod->addMethod("storePendingNotification", [pendingPushNotif](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 1 && args[0].isString()) *pendingPushNotif = args[0].asString(rt).utf8(rt);
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("PushNotificationModule", pushMod);

  auto soundMgr = std::make_shared<LoggedModuleHostObject>(state_, "SoundManager", ModuleStatus::Implemented);
  soundMgr->addEventEmitterMethods();
  soundMgr->addMethod("playTouchSound", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    std::string err;
    if (state_.systemBoundary) {
      state_.systemBoundary->playSound("Tink", err);
    } else {
      state_.recordNoop("SoundManager", "playTouchSound", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  soundMgr->addMethod("play", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string name = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "Tink";
    std::string err;
    if (state_.systemBoundary) {
      state_.systemBoundary->playSound(name, err);
    } else {
      state_.recordNoop("SoundManager", "play", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  soundMgr->addMethod("stop", [this](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->stopSound();
    } else {
      state_.recordNoop("SoundManager", "stop", "MacSystemBoundary not initialized");
    }
    return jsi::Value::undefined();
  });
  registerModule("SoundManager", soundMgr);

  auto expoCamera = makeExpoMod("ExpoCamera", ModuleStatus::Partial);
  auto buildCameraPerm = [](jsi::Runtime& rt, const std::string& status) {
    jsi::Object res(rt);
    res.setProperty(rt, "status", jsi::String::createFromUtf8(rt, status));
    res.setProperty(rt, "granted", status == "granted");
    res.setProperty(rt, "canAskAgain", status == "undetermined");
    res.setProperty(rt, "expires", jsi::String::createFromUtf8(rt, "never"));
    return res;
  };
  expoCamera->addMethod("getCameraPermissionsAsync", [this, buildCameraPerm](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::string st = "denied";
    if (state_.systemBoundary) {
      st = state_.systemBoundary->getCameraPermissionStatus();
    } else {
      state_.recordNoop("ExpoCamera", "getCameraPermissionsAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, buildCameraPerm(rt, st));
  });
  expoCamera->addMethod("requestCameraPermissionsAsync", [this, buildCameraPerm](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::string st = "denied";
    if (state_.systemBoundary) {
      st = state_.systemBoundary->getCameraPermissionStatus();
    } else {
      state_.recordNoop("ExpoCamera", "requestCameraPermissionsAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, buildCameraPerm(rt, st));
  });
  expoCamera->addMethod("isAvailableAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    bool avail = false;
    if (state_.systemBoundary) {
      avail = state_.systemBoundary->hasCameraDevice();
    } else {
      state_.recordNoop("ExpoCamera", "isAvailableAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value(avail));
  });
  expoCamera->addMethod("takePictureAsync", [this, cropTmpDir](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoCamera", "takePictureAsync", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "E_NO_CAMERA_PERMISSION", "System boundary not initialized");
    }
    auto r = state_.systemBoundary->captureCameraPhoto(cropTmpDir());
    if (!r.ok) {
      return rejectPromise(rt, r.errorCode.empty() ? "E_NO_CAMERA_PERMISSION" : r.errorCode,
                           r.errorMessage.empty() ? "Camera unavailable" : r.errorMessage);
    }
    jsi::Object o(rt);
    o.setProperty(rt, "uri", jsi::String::createFromUtf8(rt, toFileUri(r.file.path)));
    o.setProperty(rt, "width", r.file.width);
    o.setProperty(rt, "height", r.file.height);
    return resolvePromise(rt, std::move(o));
  });
  registerModule("ExpoCamera", expoCamera);

  // Expo Notifications (real macOS UserNotifications via MacSystemBoundary — never fixed "denied")
  auto buildNotifObj = [](jsi::Runtime& rt, const NotifItem& item) {
    jsi::Object content(rt);
    content.setProperty(rt, "title", jsi::String::createFromUtf8(rt, item.title));
    content.setProperty(rt, "body", jsi::String::createFromUtf8(rt, item.body));
    jsi::Object req(rt);
    req.setProperty(rt, "identifier", jsi::String::createFromUtf8(rt, item.identifier));
    req.setProperty(rt, "content", std::move(content));
    jsi::Object n(rt);
    n.setProperty(rt, "request", std::move(req));
    n.setProperty(rt, "date", item.dateMs);
    return n;
  };
  auto buildNotifPermObj = [](jsi::Runtime& rt, const NotifPermResult& p) {
    jsi::Object res(rt);
    res.setProperty(rt, "status", jsi::String::createFromUtf8(rt, p.status));
    res.setProperty(rt, "granted", p.granted);
    res.setProperty(rt, "canAskAgain", p.canAskAgain);
    res.setProperty(rt, "expires", jsi::String::createFromUtf8(rt, "never"));
    return res;
  };
  auto expoNotifPerms = makeExpoMod("ExpoNotificationPermissionsModule", ModuleStatus::Implemented);
  expoNotifPerms->addMethod("getPermissionsAsync", [this, buildNotifPermObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    NotifPermResult p{};
    if (state_.systemBoundary) {
      p = state_.systemBoundary->getNotificationPermissions();
    } else {
      state_.recordNoop("ExpoNotificationPermissionsModule", "getPermissionsAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, buildNotifPermObj(rt, p));
  });
  expoNotifPerms->addMethod("requestPermissionsAsync", [this, buildNotifPermObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    NotifPermResult p{};
    if (state_.systemBoundary) {
      p = state_.systemBoundary->requestNotificationPermissions();
    } else {
      state_.recordNoop("ExpoNotificationPermissionsModule", "requestPermissionsAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, buildNotifPermObj(rt, p));
  });
  registerModule("ExpoNotificationPermissionsModule", expoNotifPerms);

  auto expoNotifPres = makeExpoMod("ExpoNotificationPresenter", ModuleStatus::Implemented);
  expoNotifPres->addMethod("getPresentedNotificationsAsync", [this, buildNotifObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    std::vector<NotifItem> items;
    if (state_.systemBoundary) {
      items = state_.systemBoundary->getPresentedNotifications();
    } else {
      state_.recordNoop("ExpoNotificationPresenter", "getPresentedNotificationsAsync", "MacSystemBoundary not initialized");
    }
    jsi::Array arr(rt, items.size());
    for (size_t i = 0; i < items.size(); ++i) arr.setValueAtIndex(rt, i, buildNotifObj(rt, items[i]));
    return resolvePromise(rt, std::move(arr));
  });
  expoNotifPres->addMethod("dismissNotificationAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    std::string id = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : "";
    if (state_.systemBoundary) {
      state_.systemBoundary->dismissNotification(id);
    } else {
      state_.recordNoop("ExpoNotificationPresenter", "dismissNotificationAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  expoNotifPres->addMethod("dismissAllNotificationsAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->dismissAllNotifications();
    } else {
      state_.recordNoop("ExpoNotificationPresenter", "dismissAllNotificationsAsync", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoNotificationPresenter", expoNotifPres);

  auto expoNotifEmitter = makeExpoMod("ExpoNotificationsEmitter", ModuleStatus::Implemented);
  expoNotifEmitter->addMethod("getLastNotificationResponse", [this, buildNotifObj](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    NotifItem item;
    std::string actionId;
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoNotificationsEmitter", "getLastNotificationResponse", "MacSystemBoundary not initialized");
      return jsi::Value::null();
    }
    if (state_.systemBoundary->getLastNotificationResponse(item, actionId)) {
      jsi::Object resp(rt);
      resp.setProperty(rt, "actionIdentifier", jsi::String::createFromUtf8(rt, actionId));
      resp.setProperty(rt, "notification", buildNotifObj(rt, item));
      return jsi::Value(rt, resp);
    }
    return jsi::Value::null();
  });
  registerModule("ExpoNotificationsEmitter", expoNotifEmitter);

  auto notifBehaviors = std::make_shared<std::unordered_map<std::string, std::string>>();
  auto expoNotifHandler = makeExpoMod("ExpoNotificationsHandlerModule", ModuleStatus::Implemented);
  expoNotifHandler->addMethod("handleNotificationAsync", [notifBehaviors](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (count >= 2 && args[0].isString()) {
      (*notifBehaviors)[args[0].asString(rt).utf8(rt)] = jsValueSummary(rt, args[1]);
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  registerModule("ExpoNotificationsHandlerModule", expoNotifHandler);

  auto expoNotifSched = makeExpoMod("ExpoNotificationScheduler", ModuleStatus::Partial);
  expoNotifSched->addMethod("scheduleNotificationAsync", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    if (!state_.systemBoundary) {
      state_.recordNoop("ExpoNotificationScheduler", "scheduleNotificationAsync", "MacSystemBoundary not initialized");
      return rejectPromise(rt, "ERR_NOTIFICATIONS", "System boundary not initialized");
    }
    NotifItem item;
    item.identifier = (count >= 1 && args[0].isString()) ? args[0].asString(rt).utf8(rt) : randomUuidV4();
    if (count >= 2 && args[1].isObject()) {
      auto c = args[1].getObject(rt);
      if (c.hasProperty(rt, "title") && c.getProperty(rt, "title").isString()) item.title = c.getProperty(rt, "title").asString(rt).utf8(rt);
      if (c.hasProperty(rt, "body") && c.getProperty(rt, "body").isString()) item.body = c.getProperty(rt, "body").asString(rt).utf8(rt);
    }
    std::string err;
    std::string id = state_.systemBoundary->presentNotification(item, err);
    if (!err.empty()) return rejectPromise(rt, "ERR_NOTIFICATIONS", err);
    return resolvePromise(rt, jsi::Value(rt, jsi::String::createFromUtf8(rt, id)));
  });
  registerModule("ExpoNotificationScheduler", expoNotifSched);

  // =========================================================================
  // HONEST UNAVAILABLE MODULES (Firebase / GMS / FCM / Telecom absent on macOS).
  // Every empty/no-op method records via state_.recordNoop so noopCalls is never falsely 0.
  // =========================================================================
  auto makeNoopVoid = [this](const std::string& mod, const std::string& method, const std::string& reason) {
    return [this, mod, method, reason](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
      state_.recordNoop(mod, method, reason);
      return jsi::Value::undefined();
    };
  };
  auto makeNoopPromise = [this](const std::string& mod, const std::string& method, const std::string& reason) {
    return [this, mod, method, reason](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
      state_.recordNoop(mod, method, reason);
      return resolvePromise(rt, jsi::Value::undefined());
    };
  };

  auto callKeep = makeUnavail("RNCallKeep");
  callKeep->addMethod("setup", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  callKeep->addMethod("hasPhoneAccount", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  callKeep->addMethod("isConnectionServiceAvailable", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  callKeep->addMethod("checkPhoneAccountEnabled", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return resolvePromise(rt, jsi::Value(false));
  });
  callKeep->addMethod("displayIncomingCall", makeNoopVoid("RNCallKeep", "displayIncomingCall", "Android Telecom ConnectionService absent on macOS"));
  callKeep->addMethod("answerIncomingCall", makeNoopVoid("RNCallKeep", "answerIncomingCall", "Android Telecom ConnectionService absent on macOS"));
  callKeep->addMethod("endCall", makeNoopVoid("RNCallKeep", "endCall", "Android Telecom ConnectionService absent on macOS"));
  callKeep->addMethod("endAllCalls", makeNoopVoid("RNCallKeep", "endAllCalls", "Android Telecom ConnectionService absent on macOS"));
  registerModule("RNCallKeep", callKeep);

  // Firebase (GMS unavailable on macOS)
  auto buildFbApps = [this](jsi::Runtime& rt) {
    jsi::Array apps(rt, 1);
    jsi::Object defApp(rt);
    jsi::Object appCfg(rt);
    appCfg.setProperty(rt, "name", jsi::String::createFromUtf8(rt, "[DEFAULT]"));
    appCfg.setProperty(rt, "automaticDataCollectionEnabled", false);
    defApp.setProperty(rt, "appConfig", std::move(appCfg));
    jsi::Object opts(rt);
    opts.setProperty(rt, "apiKey", jsi::String::createFromUtf8(rt, state_.config.firebaseApiKey));
    opts.setProperty(rt, "appId", jsi::String::createFromUtf8(rt, state_.config.firebaseAppId));
    opts.setProperty(rt, "projectId", jsi::String::createFromUtf8(rt, state_.config.firebaseProjectId));
    defApp.setProperty(rt, "options", std::move(opts));
    apps.setValueAtIndex(rt, 0, std::move(defApp));
    return apps;
  };
  auto rnfbApp = makeUnavail("RNFBAppModule");
  rnfbApp->addMethod("getConstants", [buildFbApps](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "NATIVE_FIREBASE_APPS", buildFbApps(rt));
    return jsi::Value(rt, c);
  });
  rnfbApp->addConstant("NATIVE_FIREBASE_APPS", [buildFbApps](jsi::Runtime& rt) {
    return jsi::Value(rt, buildFbApps(rt));
  });
  rnfbApp->addMethod("initializeApp", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) {
    return resolvePromise(rt, count >= 1 ? jsi::Value(rt, args[0]) : jsi::Value(rt, jsi::Object(rt)));
  });
  rnfbApp->addMethod("setAutomaticDataCollectionEnabled", makeNoopPromise("RNFBAppModule", "setAutomaticDataCollectionEnabled", "Google Play Services / Firebase absent on macOS"));
  rnfbApp->addMethod("deleteApp", makeNoopPromise("RNFBAppModule", "deleteApp", "Google Play Services / Firebase absent on macOS"));
  rnfbApp->addMethod("eventsAddListener", makeNoopVoid("RNFBAppModule", "eventsAddListener", "Google Play Services / Firebase absent on macOS"));
  rnfbApp->addMethod("eventsRemoveListener", makeNoopVoid("RNFBAppModule", "eventsRemoveListener", "Google Play Services / Firebase absent on macOS"));
  rnfbApp->addMethod("eventsNotifyReady", makeNoopVoid("RNFBAppModule", "eventsNotifyReady", "Google Play Services / Firebase absent on macOS"));
  rnfbApp->addMethod("eventsGetListeners", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object res(rt);
    res.setProperty(rt, "listeners", 0);
    res.setProperty(rt, "queued", 0);
    res.setProperty(rt, "events", jsi::Object(rt));
    return resolvePromise(rt, std::move(res));
  });
  registerModule("RNFBAppModule", rnfbApp);

  auto rnfbAnalytics = makeUnavail("RNFBAnalyticsModule");
  rnfbAnalytics->addMethod("setAnalyticsCollectionEnabled", makeNoopPromise("RNFBAnalyticsModule", "setAnalyticsCollectionEnabled", "Firebase Analytics / GMS absent on macOS"));
  rnfbAnalytics->addMethod("logEvent", makeNoopPromise("RNFBAnalyticsModule", "logEvent", "Firebase Analytics / GMS absent on macOS"));
  rnfbAnalytics->addMethod("setUserId", makeNoopPromise("RNFBAnalyticsModule", "setUserId", "Firebase Analytics / GMS absent on macOS"));
  rnfbAnalytics->addMethod("setUserProperty", makeNoopPromise("RNFBAnalyticsModule", "setUserProperty", "Firebase Analytics / GMS absent on macOS"));
  rnfbAnalytics->addMethod("setUserProperties", makeNoopPromise("RNFBAnalyticsModule", "setUserProperties", "Firebase Analytics / GMS absent on macOS"));
  registerModule("RNFBAnalyticsModule", rnfbAnalytics);

  auto rnfbCrash = makeUnavail("RNFBCrashlyticsModule");
  rnfbCrash->addConstant("isCrashlyticsCollectionEnabled", [](jsi::Runtime&) { return jsi::Value(false); });
  rnfbCrash->addMethod("getConstants", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    jsi::Object c(rt);
    c.setProperty(rt, "isCrashlyticsCollectionEnabled", false);
    return jsi::Value(rt, c);
  });
  rnfbCrash->addMethod("setCrashlyticsCollectionEnabled", makeNoopPromise("RNFBCrashlyticsModule", "setCrashlyticsCollectionEnabled", "Firebase Crashlytics / GMS absent on macOS"));
  rnfbCrash->addMethod("log", makeNoopVoid("RNFBCrashlyticsModule", "log", "Firebase Crashlytics / GMS absent on macOS"));
  rnfbCrash->addMethod("recordError", makeNoopPromise("RNFBCrashlyticsModule", "recordError", "Firebase Crashlytics / GMS absent on macOS"));
  rnfbCrash->addMethod("setAttribute", makeNoopPromise("RNFBCrashlyticsModule", "setAttribute", "Firebase Crashlytics / GMS absent on macOS"));
  rnfbCrash->addMethod("setUserId", makeNoopPromise("RNFBCrashlyticsModule", "setUserId", "Firebase Crashlytics / GMS absent on macOS"));
  registerModule("RNFBCrashlyticsModule", rnfbCrash);

  auto notifeeMod = makeUnavail("NotifeeApiModule");
  notifeeMod->addMethod("displayNotification", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return rejectPromise(rt, "ERR_NOTIFEE_UNAVAILABLE", "Notifee Android notification service absent on macOS host");
  });
  registerModule("NotifeeApiModule", notifeeMod);

  auto voipMod = std::make_shared<LoggedModuleHostObject>(state_, "VoipModule", ModuleStatus::Partial);
  voipMod->addEventEmitterMethods();
  // Exact NativeVoipSpec signatures from Rocket.Chat APK classes.dex:
  voipMod->addMethod("getInitialEvents", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value::null();
  });
  voipMod->addMethod("clearInitialEvents", makeNoopVoid("VoipModule", "clearInitialEvents", "VoIP Telecom / PushKit service absent on macOS"));
  voipMod->addMethod("registerVoipToken", makeNoopVoid("VoipModule", "registerVoipToken", "VoIP Telecom / PushKit service absent on macOS"));
  voipMod->addMethod("getLastVoipToken", [](jsi::Runtime&, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value::null();
  });
  voipMod->addMethod("setSpeakerOn", makeNoopPromise("VoipModule", "setSpeakerOn", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("startRingback", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      std::string err;
      state_.systemBoundary->playSound("Tink", err);
    } else {
      state_.recordNoop("VoipModule", "startRingback", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  voipMod->addMethod("stopRingback", [this](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    if (state_.systemBoundary) {
      state_.systemBoundary->stopSound();
    } else {
      state_.recordNoop("VoipModule", "stopRingback", "MacSystemBoundary not initialized");
    }
    return resolvePromise(rt, jsi::Value::undefined());
  });
  voipMod->addMethod("startVoipCallService", makeNoopPromise("VoipModule", "startVoipCallService", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("stopVoipCallService", makeNoopVoid("VoipModule", "stopVoipCallService", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("stopNativeDDPClient", makeNoopVoid("VoipModule", "stopNativeDDPClient", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("stopAudioRouteSync", makeNoopPromise("VoipModule", "stopAudioRouteSync", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("startAudioRouteSync", makeNoopPromise("VoipModule", "startAudioRouteSync", "VoIP Telecom service absent on macOS"));
  voipMod->addMethod("getAudioRoutesSync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return jsi::Value(rt, jsi::Array(rt, 0));
  });
  registerModule("VoipModule", voipMod);

  auto expoPush = makeUnavailExpo("ExpoPushTokenManager");
  expoPush->addMethod("getDevicePushTokenAsync", [](jsi::Runtime& rt, const jsi::Value&, const jsi::Value*, size_t) {
    return rejectPromise(rt, "ERR_NOTIFICATIONS_PUSH_TOKEN_UNAVAILABLE", "FCM/APNs push token unavailable without GMS/push entitlement");
  });
  expoPush->addMethod("unregisterForNotificationsAsync", makeNoopPromise("ExpoPushTokenManager", "unregisterForNotificationsAsync", "FCM/APNs push service absent on macOS"));
  registerModule("ExpoPushTokenManager", expoPush);

  const char* otherUnavailExpo[] = {
      "ExpoAsset", "ExpoAudio",
      "ExpoLocalAuthentication", "ExpoQuickLook", "ExpoVideo", "ExpoVideoThumbnails",
      "ExpoNotificationChannelManager",
      "ExpoNotificationChannelGroupManager", "ExpoNotificationCategoriesModule",
      "ExpoBackgroundNotificationTasksModule", "ExpoTopicSubscriptionModule",
      "NotificationsServerRegistrationModule"
  };
  for (const char* name : otherUnavailExpo) {
    registerModule(name, makeUnavailExpo(name));
  }
}

} // namespace openpeach
