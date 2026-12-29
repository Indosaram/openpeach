#include <hermes/hermes.h>
#include <jsi/jsi.h>

#include "fabric_ui_manager.h"
#include "host_state.h"
#include "native_module_registry.h"
#include "report.h"
#include "runtime_setup.h"

#include <algorithm>
#include <cstdint>
#include <fstream>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

using namespace facebook;
using namespace openpeach;

namespace {

struct FileBuffer : public jsi::Buffer {
  std::vector<uint8_t> bytes;
  explicit FileBuffer(std::vector<uint8_t>&& b) : bytes(std::move(b)) {}
  size_t size() const override { return bytes.size(); }
  const uint8_t* data() const override { return bytes.data(); }
};

} // namespace

int main(int argc, char** argv) {
  auto* rootApi = jsi::castInterface<facebook::hermes::IHermesRootAPI>(facebook::hermes::makeHermesRootAPI());
  uint32_t hbcVersion = rootApi ? rootApi->getBytecodeVersion() : 0;

  HostConfig cfg;
  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--version") {
      std::cout << "openpeach-hermes-jsi-host 0.3.0\n"
                << "HBC bytecode version: " << hbcVersion << "\n";
      return 0;
    } else if (arg == "--bundle" && i + 1 < argc) {
      cfg.bundlePath = argv[++i];
    } else if (arg == "--app" && i + 1 < argc) {
      cfg.appName = argv[++i];
    } else if (arg == "--app-version" && i + 1 < argc) {
      cfg.appVersion = argv[++i];
    } else if (arg == "--build-number" && i + 1 < argc) {
      cfg.buildNumber = argv[++i];
    } else if (arg == "--bundle-id" && i + 1 < argc) {
      cfg.bundleId = argv[++i];
    } else if (arg == "--device-id" && i + 1 < argc) {
      cfg.deviceId = argv[++i];
    } else if (arg == "--build-id" && i + 1 < argc) {
      cfg.buildId = argv[++i];
    } else if (arg == "--fingerprint" && i + 1 < argc) {
      cfg.fingerprint = argv[++i];
    } else if (arg == "--serial" && i + 1 < argc) {
      cfg.serial = argv[++i];
    } else if (arg == "--locale" && i + 1 < argc) {
      cfg.locale = argv[++i];
    } else if (arg == "--timezone" && i + 1 < argc) {
      cfg.timezone = argv[++i];
    } else if (arg == "--color-scheme" && i + 1 < argc) {
      cfg.colorScheme = argv[++i];
    } else if (arg == "--font-scale" && i + 1 < argc) {
      cfg.fontScale = std::stod(argv[++i]);
    } else if (arg == "--bugsnag-api-key" && i + 1 < argc) {
      cfg.bugsnagApiKey = argv[++i];
    } else if (arg == "--firebase-api-key" && i + 1 < argc) {
      cfg.firebaseApiKey = argv[++i];
    } else if (arg == "--firebase-app-id" && i + 1 < argc) {
      cfg.firebaseAppId = argv[++i];
    } else if (arg == "--firebase-project-id" && i + 1 < argc) {
      cfg.firebaseProjectId = argv[++i];
    } else if (arg == "--platform" && i + 1 < argc) {
      cfg.platform = argv[++i];
    } else if (arg == "--width" && i + 1 < argc) {
      cfg.width = std::stod(argv[++i]);
    } else if (arg == "--height" && i + 1 < argc) {
      cfg.height = std::stod(argv[++i]);
    } else if (arg == "--scale" && i + 1 < argc) {
      cfg.scale = std::stod(argv[++i]);
    } else if (arg == "--physical-width" && i + 1 < argc) {
      cfg.physicalWidth = std::stod(argv[++i]);
    } else if (arg == "--physical-height" && i + 1 < argc) {
      cfg.physicalHeight = std::stod(argv[++i]);
    } else if (arg == "--status-bar-height" && i + 1 < argc) {
      cfg.statusBarHeight = std::stod(argv[++i]);
    } else if (arg == "--inset-top" && i + 1 < argc) {
      cfg.insetTop = std::stod(argv[++i]);
    } else if (arg == "--inset-bottom" && i + 1 < argc) {
      cfg.insetBottom = std::stod(argv[++i]);
    } else if (arg == "--inset-left" && i + 1 < argc) {
      cfg.insetLeft = std::stod(argv[++i]);
    } else if (arg == "--inset-right" && i + 1 < argc) {
      cfg.insetRight = std::stod(argv[++i]);
    } else if (arg == "--os-version" && i + 1 < argc) {
      cfg.osVersion = argv[++i];
    } else if (arg == "--brand" && i + 1 < argc) {
      cfg.brand = argv[++i];
    } else if (arg == "--manufacturer" && i + 1 < argc) {
      cfg.manufacturer = argv[++i];
    } else if (arg == "--model-name" && i + 1 < argc) {
      cfg.modelName = argv[++i];
    } else if (arg == "--device-name" && i + 1 < argc) {
      cfg.deviceName = argv[++i];
    } else if (arg == "--form-factor" && i + 1 < argc) {
      cfg.formFactor = argv[++i];
    } else if (arg == "--storage-dir" && i + 1 < argc) {
      cfg.storageDir = argv[++i];
    } else if (arg == "--interact" && i + 1 < argc) {
      cfg.interactPath = argv[++i];
    } else if (arg == "--next-tree-out" && i + 1 < argc) {
      cfg.nextTreeOutPath = argv[++i];
    } else if (arg == "--system-boundary" && i + 1 < argc) {
      cfg.systemBoundaryPath = argv[++i];
    } else if (arg == "--no-run-app") {
      cfg.runApp = false;
    } else if (arg == "--max-timer-ticks" && i + 1 < argc) {
      cfg.maxTimerTicks = std::stoi(argv[++i]);
    } else if (arg == "--json-report" && i + 1 < argc) {
      cfg.jsonReportPath = argv[++i];
    } else if (arg == "--tree-out" && i + 1 < argc) {
      cfg.treeOutPath = argv[++i];
    } else if (!arg.empty() && arg[0] != '-' && cfg.bundlePath.empty()) {
      cfg.bundlePath = arg;
    }
  }

  if (cfg.bundlePath.empty()) {
    std::cerr << "Usage: openpeach-hermes-jsi-host --bundle <path.hbc> [--app <name>] [--platform android|ios] [--json-report <path>]\n";
    return 2;
  }

  std::ifstream file(cfg.bundlePath, std::ios::binary | std::ios::ate);
  if (!file) {
    std::cerr << "Error: cannot open bundle: " << cfg.bundlePath << "\n";
    return 2;
  }
  std::streamsize sz = file.tellg();
  file.seekg(0, std::ios::beg);
  std::vector<uint8_t> rawBytes(static_cast<size_t>(sz));
  if (sz > 0 && !file.read(reinterpret_cast<char*>(rawBytes.data()), sz)) {
    std::cerr << "Error: failed reading bundle bytes: " << cfg.bundlePath << "\n";
    return 2;
  }

  HostState state;
  state.config = cfg;
  state.colorScheme = cfg.colorScheme;
  if (!cfg.systemBoundaryPath.empty()) {
    std::string sbErr;
    state.systemBoundary = createInjectedMacSystemBoundary(cfg.systemBoundaryPath, sbErr);
    if (!state.systemBoundary) {
      std::cerr << "Error: failed loading --system-boundary: " << sbErr << "\n";
      return 2;
    }
  } else {
    state.systemBoundary = createRealMacSystemBoundary();
  }

  if (rootApi) {
    std::string sanityErr;
    if (rootApi->isHermesBytecode(rawBytes.data(), rawBytes.size())) {
      if (!rootApi->hermesBytecodeSanityCheck(rawBytes.data(), rawBytes.size(), &sanityErr)) {
        std::cerr << "Error: HBC sanity check failed: " << sanityErr << "\n";
        return 3;
      }
      state.level1_bytecodeLoaded = true;
    } else {
      std::cerr << "Warning: input is not HBC bytecode; evaluating as JS source.\n";
    }
  }

  ::hermes::vm::RuntimeConfig runtimeConfig =
      ::hermes::vm::RuntimeConfig::Builder()
          .withMicrotaskQueue(true)
          .withIntl(true)
          .build();

  std::unique_ptr<facebook::hermes::HermesRuntime> runtime = facebook::hermes::makeHermesRuntime(runtimeConfig);
  NativeModuleRegistry registry(state);
  installReactNativeGlobals(*runtime, state, registry);

  auto buffer = std::make_shared<FileBuffer>(std::move(rawBytes));

  bool evalReturnedCleanly = false;
  try {
    runtime->evaluateJavaScript(buffer, cfg.bundlePath);
    runtime->drainMicrotasks();
    evalReturnedCleanly = true;
  } catch (const jsi::JSError& e) {
    state.recordFatalException();
    state.globalEvalError = e.getMessage() + "\n" + e.getStack();
    std::cerr << "[GlobalEvalError] " << state.globalEvalError << "\n";
  } catch (const std::exception& e) {
    state.recordFatalException();
    state.globalEvalError = e.what();
    std::cerr << "[GlobalEvalStdError] " << state.globalEvalError << "\n";
  }

  // Level 2 is true ONLY when global evaluation completed with no fatal exception.
  state.level2_globalEvalCompleted = evalReturnedCleanly && !state.hasFatalEvalException;
  state.level2_usedNoops = state.level2_globalEvalCompleted && state.totalNoopCalls > 0;
  if (!state.level2_globalEvalCompleted && state.globalEvalError.empty() && !state.exceptions.empty()) {
    state.globalEvalError = state.exceptions.front();
  }

  // Always inspect AppRegistry keys for diagnostics, but LogBox never counts as the app's own key.
  try {
    jsi::Value arVal = findAppRegistry(*runtime);
    if (arVal.isObject()) {
      jsi::Object ar = arVal.getObject(*runtime);
      if (ar.hasProperty(*runtime, "getAppKeys")) {
        jsi::Value keysVal = ar.getPropertyAsFunction(*runtime, "getAppKeys").callWithThis(*runtime, ar);
        if (keysVal.isObject() && keysVal.getObject(*runtime).isArray(*runtime)) {
          jsi::Array keys = keysVal.getObject(*runtime).getArray(*runtime);
          size_t len = keys.size(*runtime);
          for (size_t i = 0; i < len; ++i) {
            jsi::Value item = keys.getValueAtIndex(*runtime, i);
            if (item.isString()) {
              std::string k = item.getString(*runtime).utf8(*runtime);
              state.registeredAppKeys.push_back(k);
              if (k != "LogBox") {
                state.appKeys.push_back(k);
              }
            }
          }
        }
      }

      // Level 3: app's own key registered (LogBox never counts).
      if (!cfg.appName.empty()) {
        state.level3_appRegistryRegistered =
            cfg.appName != "LogBox" &&
            std::find(state.appKeys.begin(), state.appKeys.end(), cfg.appName) != state.appKeys.end();
      } else {
        state.level3_appRegistryRegistered = !state.appKeys.empty();
      }
      state.level3_usedNoops = state.level3_appRegistryRegistered && state.totalNoopCalls > 0;

      if (cfg.runApp && state.level2_globalEvalCompleted && state.level3_appRegistryRegistered) {
        std::string targetKey = !cfg.appName.empty() ? cfg.appName : state.appKeys.front();
        state.invokedAppKey = targetKey;
        if (ar.hasProperty(*runtime, "runApplication")) {
          state.inRunApplication = true;
          bool runAppReturnedCleanly = false;
          try {
            jsi::Object params(*runtime);
            params.setProperty(*runtime, "rootTag", 1);
            params.setProperty(*runtime, "initialProps", jsi::Object(*runtime));
            params.setProperty(*runtime, "fabric", true);
            ar.getPropertyAsFunction(*runtime, "runApplication")
                .callWithThis(*runtime, ar, jsi::String::createFromUtf8(*runtime, targetKey), std::move(params));
            drainTimers(*runtime, state, cfg.maxTimerTicks);
            if (!cfg.interactPath.empty() && !cfg.treeOutPath.empty() && !cfg.nextTreeOutPath.empty()) {
              std::ofstream initialTreeOut(cfg.treeOutPath);
              initialTreeOut << serializeCommittedTreeJson(state, 1);
            }
            if (!cfg.interactPath.empty()) {
              runInteractionScript(*runtime, state, cfg.interactPath);
            }
            runAppReturnedCleanly = true;
          } catch (const jsi::JSError& e) {
            state.recordFatalException();
            state.runApplicationError = e.getMessage() + "\n" + e.getStack();
            std::cerr << "[RunApplicationError] " << state.runApplicationError << "\n";
          } catch (const std::exception& e) {
            state.recordFatalException();
            state.runApplicationError = e.what();
            std::cerr << "[RunApplicationStdError] " << state.runApplicationError << "\n";
          }
          state.inRunApplication = false;

          state.level4_runApplicationCompleted =
              runAppReturnedCleanly && !state.hasFatalRunAppException;
          state.level4_usedNoops = state.level4_runApplicationCompleted && state.totalNoopCalls > 0;
          if (!state.level4_runApplicationCompleted && state.runApplicationError.empty() && !state.exceptions.empty()) {
            state.runApplicationError = state.exceptions.back();
          }
        }
      }
    }
  } catch (const jsi::JSError& e) {
    state.recordFatalException();
    state.runApplicationError = e.getMessage() + "\n" + e.getStack();
    std::cerr << "[AppRegistryInspectError] " << state.runApplicationError << "\n";
  } catch (const std::exception& e) {
    state.recordFatalException();
    state.runApplicationError = e.what();
    std::cerr << "[AppRegistryInspectStdError] " << state.runApplicationError << "\n";
  }

  // Level 5: UI calls from the app's own runApplication phase only (never eval-time UI calls or LogBox).
  state.level5_uiCallsRecorded =
      !state.invokedAppKey.empty() &&
      state.invokedAppKey != "LogBox" &&
      state.runApplicationUiCalls > 0;
  state.level5_usedNoops = state.level5_uiCallsRecorded && state.totalNoopCalls > 0;

  std::string report = buildJsonReport(state, hbcVersion);
  if (!cfg.jsonReportPath.empty()) {
    std::ofstream out(cfg.jsonReportPath);
    out << report;
  }
  if (!cfg.nextTreeOutPath.empty()) {
    std::ofstream nextTreeOut(cfg.nextTreeOutPath);
    nextTreeOut << serializeCommittedTreeJson(state, 1);
  }
  if (!cfg.treeOutPath.empty() && (cfg.interactPath.empty() || cfg.nextTreeOutPath.empty())) {
    std::ofstream treeOut(cfg.treeOutPath);
    treeOut << serializeCommittedTreeJson(state, 1);
  }
  std::cout << "__OPENPEACH_JSI_REPORT_BEGIN__\n" << report << "__OPENPEACH_JSI_REPORT_END__\n";

  // Signal all in-flight network/image transfers to abort and wait for detached
  // threads to exit before HostState and HermesRuntime are destroyed.
  state.shutdownAndWaitForNetworkOps();

  // Release all JSI handles before HermesRuntime is destroyed.
  clearShadowTreeHandles(state);
  state.linkedRootNodes.clear();
  state.timers.clear();

  const bool ok =
      state.level1_bytecodeLoaded &&
      state.level2_globalEvalCompleted &&
      state.level3_appRegistryRegistered &&
      !state.hasFatalExceptions &&
      (!cfg.runApp || (state.level4_runApplicationCompleted && state.level5_uiCallsRecorded));
  return ok ? 0 : 1;
}
