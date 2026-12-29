#pragma once

#include <jsi/jsi.h>

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "macos_system_bridge.h"

namespace openpeach {

namespace jsi = facebook::jsi;

std::string jsonEscape(const std::string& s);
std::string jsValueSummary(jsi::Runtime& rt, const jsi::Value& v, int depth = 0);
std::string jsValueToJson(jsi::Runtime& rt, const jsi::Value& v, int depth = 0);

class ShadowNodeHostObject;

struct PendingFabricEvent {
  int reactTag = 0;
  std::string eventName;
  std::shared_ptr<jsi::Value> eventTarget;
  // Payload type: "layout" or "insets"
  std::string payloadKind;
  double x = 0.0;
  double y = 0.0;
  double width = 0.0;
  double height = 0.0;
};

struct HostConfig {
  std::string bundlePath;
  std::string appName;
  std::string appVersion;
  std::string buildNumber;
  std::string bundleId;
  std::string deviceId;
  std::string buildId;
  std::string fingerprint;
  std::string serial;
  std::string locale;
  std::string timezone;
  std::string colorScheme = "light";
  double fontScale = 1.0;
  std::string bugsnagApiKey;
  std::string firebaseApiKey;
  std::string firebaseAppId;
  std::string firebaseProjectId;
  std::string platform = "android";
  std::string jsonReportPath;
  std::string treeOutPath;
  std::string storageDir;
  std::string interactPath;
  std::string nextTreeOutPath;
  std::string systemBoundaryPath;
  // Device metrics are supplied by the runner from packages/core/src/device-presets.ts.
  // No typed-in phone dimensions or insets here.
  double width = 0.0;
  double height = 0.0;
  double scale = 1.0;
  double physicalWidth = 0.0;
  double physicalHeight = 0.0;
  double statusBarHeight = 0.0;
  double insetTop = 0.0;
  double insetBottom = 0.0;
  double insetLeft = 0.0;
  double insetRight = 0.0;
  std::string osVersion;
  std::string brand;
  std::string manufacturer;
  std::string modelName;
  std::string deviceName;
  std::string formFactor = "phone";
  bool runApp = true;
  int maxTimerTicks = 128;
};

struct ModuleRequestLog {
  std::string kind; // "turbo", "legacy", "method", "flushQueue", "syncHook", "expo", "nitro", "worklets", "reanimated"
  std::string module;
  std::string method;
  bool implemented;
  std::string detail;
};

struct NoopCallRecord {
  std::string module;
  std::string method;
  std::string reason; // source file & version justifying why native side is a legitimate no-op here
  size_t count = 0;
};

struct UiCallLog {
  std::string surface; // "UIManager" | "Fabric"
  std::string phase;   // "eval" | "runApplication"
  std::string method;
  std::string argsSummary;
};

struct GestureHandlerRecord {
  std::string handlerName;
  int handlerTag = 0;
  int attachedView = -1;
  int actionType = 0;
  std::string configSummary;
  std::string relationsSummary;
};

struct TimerEntry {
  int id = 0;
  bool cancelled = false;
  bool interval = false;
  double delayMs = 0.0;
  double dueMs = 0.0;
  std::shared_ptr<jsi::Function> callback;
  // For RN Timing module callbacks (which invoke JSTimers.callTimers([id]))
  bool rnTimingModule = false;
};

struct BugsnagState {
  std::string context;
  std::string userId;
  std::string userEmail;
  std::string userName;
  std::vector<std::string> breadcrumbs;
  std::unordered_map<std::string, std::string> metadata;
  std::unordered_map<std::string, std::string> featureFlags;
  bool sessionActive = false;
  bool sessionPaused = false;
};

struct PendingDeviceEvent {
  std::string eventName;
  std::string argsJson; // JSON array of arguments passed to RCTDeviceEventEmitter.emit(eventName, ...args)
};

struct PendingGestureOp {
  std::string op; // create, attach, setConfig, updateConfig, configureRelations, drop
  int handlerTag = 0;
  std::string handlerName;
  int viewTag = -1;
  int actionType = 0;
  std::string payload;
};

struct HostState {
  HostConfig config;
  std::chrono::steady_clock::time_point startTime = std::chrono::steady_clock::now();

  std::vector<ModuleRequestLog> moduleLogs;
  std::vector<UiCallLog> uiCalls;
  std::vector<std::string> jsLogs;
  std::vector<std::string> exceptions;
  std::unordered_set<std::string> unimplementedModules;
  std::unordered_set<std::string> unavailableModules;
  std::unordered_set<std::string> implementedModulesHit;
  std::unordered_set<std::string> partialModulesHit;
  std::unordered_set<std::string> unimplementedMethods;

  // Async event bridge for libcurl Networking / WebSocketModule
  std::mutex asyncEventMutex;
  std::condition_variable asyncEventCv;
  std::vector<PendingDeviceEvent> pendingDeviceEvents;
  std::atomic<int> activeNetworkOps{0};
  std::atomic<int> openWebSockets{0};
  std::shared_ptr<MacSystemBoundary> systemBoundary;
  std::atomic<bool> shuttingDown{false};
  std::mutex activeAbortFlagsMutex;
  std::vector<std::shared_ptr<std::atomic<bool>>> activeAbortFlags;
  std::mutex networkThreadsMutex;
  std::vector<std::thread> networkThreads;

  ~HostState() {
    shutdownAndWaitForNetworkOps();
  }

  void registerAbortFlag(const std::shared_ptr<std::atomic<bool>>& flag) {
    std::lock_guard<std::mutex> lk(activeAbortFlagsMutex);
    activeAbortFlags.push_back(flag);
  }

  void spawnNetworkThread(std::function<void()> fn) {
    activeNetworkOps.fetch_add(1);
    std::lock_guard<std::mutex> lk(networkThreadsMutex);
    networkThreads.emplace_back([this, fn = std::move(fn)]() mutable {
      try {
        fn();
      } catch (...) {
      }
      {
        std::lock_guard<std::mutex> evLk(asyncEventMutex);
        activeNetworkOps.fetch_sub(1);
        asyncEventCv.notify_all();
      }
    });
  }

  void shutdownAndWaitForNetworkOps() {
    shuttingDown.store(true);
    {
      std::lock_guard<std::mutex> lk(activeAbortFlagsMutex);
      for (const auto& f : activeAbortFlags) {
        if (f) f->store(true);
      }
      activeAbortFlags.clear();
    }
    std::vector<std::thread> toJoin;
    {
      std::lock_guard<std::mutex> lk(networkThreadsMutex);
      toJoin.swap(networkThreads);
    }
    for (auto& t : toJoin) {
      if (t.joinable()) t.join();
    }
    std::unique_lock<std::mutex> lk(asyncEventMutex);
    asyncEventCv.wait(lk, [this]() { return activeNetworkOps.load() == 0; });
  }

  // Shared HTTP cookie jar (url/host -> name -> value) shared by Networking + RNCookieManager
  std::mutex cookieMutex;
  std::unordered_map<std::string, std::unordered_map<std::string, std::string>> cookieJar;

  // Shared Blob store (blobId -> raw bytes) shared by BlobModule + Networking + WebSocketModule
  std::mutex blobMutex;
  std::unordered_map<std::string, std::vector<uint8_t>> blobStore;
  std::atomic<bool> blobNetworkingEnabled{false};
  std::unordered_set<int> blobWebSocketIds;

  // Pending gesture handler operations queued until RNGestureHandlerModule.flushOperations()
  std::vector<PendingGestureOp> pendingGestureOps;
  bool jsResponderBlockNative = false;
  bool backPressInvoked = false;

  // Loaded font family -> local file path (populated by ExpoFontLoader, read by ExpoFontUtils)
  std::unordered_map<std::string, std::string> loadedFontPaths;

  // Legitimate no-op calls recorded with module, method, source reason, and count.
  std::map<std::pair<std::string, std::string>, NoopCallRecord> noopCalls;
  size_t totalNoopCalls = 0;

  int nextTimerId = 1;
  std::vector<TimerEntry> timers;
  double virtualNowMs = 0.0;
  bool sendIdleEvents = false;

  // Fabric shadow node registry (real host objects, not fake success)
  int nextShadowNodeHandle = 1;
  std::unordered_set<int> activeShadowNodes;
  std::unordered_map<int, std::shared_ptr<jsi::Value>> linkedRootNodes;
  std::shared_ptr<jsi::Function> fabricEventHandler;
  std::unordered_map<int, std::vector<std::shared_ptr<ShadowNodeHostObject>>> committedRoots;
  std::vector<PendingFabricEvent> pendingFabricEvents;
  std::unordered_set<int> dispatchedInsetsTags;
  std::unordered_set<int> dispatchedLayoutTags;
  size_t committedRootCount = 0;
  size_t dispatchedFabricEvents = 0;

  // Real in-memory state for UI/platform modules
  std::string colorScheme = "light";
  bool allowRTL = true;
  bool forceRTL = false;
  bool swapLeftAndRightInRTL = true;
  std::string statusBarStyle = "default";
  bool statusBarHidden = false;
  int statusBarColor = 0;
  bool statusBarTranslucent = false;
  std::string navBarStyle = "light";
  bool navBarHidden = false;

  // Real in-memory state for RNGestureHandlerModule
  std::unordered_map<int, GestureHandlerRecord> gestureHandlers;

  // Real in-memory state for BugsnagReactNative
  BugsnagState bugsnag;

  // Real in-memory state for Worklets / SSLPinning / NetInfo / KeepAwake / SystemUI / Focus / Responder
  bool workletsInstalled = false;
  bool workletsStarted = false;
  std::unordered_map<std::string, std::string> sslCertificates;
  std::string netInfoConfig;
  std::unordered_set<std::string> keepAwakeTags;
  std::string systemUiBackgroundColor;
  int focusedInputTag = -1;
  bool keyboardVisible = false;

  // Execution phase tracking for honest levels
  bool inRunApplication = false;
  size_t runApplicationUiCalls = 0;

  // Levels reached
  bool level1_bytecodeLoaded = false;
  bool level2_globalEvalCompleted = false;
  bool level3_appRegistryRegistered = false;
  bool level4_runApplicationCompleted = false;
  bool level5_uiCallsRecorded = false;

  // Whether any no-op was called by the time each level was reached
  bool level2_usedNoops = false;
  bool level3_usedNoops = false;
  bool level4_usedNoops = false;
  bool level5_usedNoops = false;

  bool hasFatalExceptions = false;
  bool hasFatalEvalException = false;
  bool hasFatalRunAppException = false;

  std::vector<std::string> registeredAppKeys;
  std::vector<std::string> appKeys; // excludes RN internal LogBox
  std::string invokedAppKey;
  std::string globalEvalError;
  std::string runApplicationError;

  double nowMs() const;

  void logModule(const std::string& kind,
                 const std::string& module,
                 const std::string& method,
                 bool implemented,
                 const std::string& detail = "");

  void logUnavailableModule(const std::string& kind,
                            const std::string& module,
                            const std::string& detail = "");

  void pushDeviceEvent(const std::string& eventName, const std::string& argsJson);

  void recordNoop(const std::string& module,
                  const std::string& method,
                  const std::string& reason);

  void logUi(const std::string& surface,
             const std::string& method,
             const std::string& argsSummary);

  void recordFatalException();

  // Creates host callbacks passed directly into embedded JS bootstrap IIFEs
  // so every proxy call and legitimate no-op is logged without polluting globalThis.
  jsi::Function makeJsRecordCallFn(jsi::Runtime& rt);
  jsi::Function makeJsRecordNoopFn(jsi::Runtime& rt);
};

} // namespace openpeach
