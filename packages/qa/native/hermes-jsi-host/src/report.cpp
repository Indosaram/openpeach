#include "report.h"
#include "fabric_ui_manager.h"

#include <algorithm>
#include <sstream>
#include <vector>

namespace openpeach {

std::string buildJsonReport(const HostState& state, uint32_t hermesHbcVersion) {
  std::ostringstream oss;
  oss << "{\n";
  oss << "  \"runtime\": \"openpeach-hermes-jsi-host\",\n";
  oss << "  \"hermesHbcVersion\": " << hermesHbcVersion << ",\n";
  oss << "  \"bundlePath\": \"" << jsonEscape(state.config.bundlePath) << "\",\n";
  oss << "  \"platform\": \"" << jsonEscape(state.config.platform) << "\",\n";
  oss << "  \"levels\": {\n";
  oss << "    \"level1_bytecodeLoaded\": " << (state.level1_bytecodeLoaded ? "true" : "false") << ",\n";
  oss << "    \"level2_globalEvalCompleted\": " << (state.level2_globalEvalCompleted ? "true" : "false") << ",\n";
  oss << "    \"level3_appRegistryRegistered\": " << (state.level3_appRegistryRegistered ? "true" : "false") << ",\n";
  oss << "    \"level4_runApplicationCompleted\": " << (state.level4_runApplicationCompleted ? "true" : "false") << ",\n";
  oss << "    \"level5_uiCallsRecorded\": " << (state.level5_uiCallsRecorded ? "true" : "false") << "\n";
  oss << "  },\n";
  oss << "  \"usedNoops\": " << (state.totalNoopCalls > 0 ? "true" : "false") << ",\n";
  oss << "  \"levelsReachedWithNoops\": {\n";
  oss << "    \"level2_globalEvalCompleted\": " << (state.level2_usedNoops ? "true" : "false") << ",\n";
  oss << "    \"level3_appRegistryRegistered\": " << (state.level3_usedNoops ? "true" : "false") << ",\n";
  oss << "    \"level4_runApplicationCompleted\": " << (state.level4_usedNoops ? "true" : "false") << ",\n";
  oss << "    \"level5_uiCallsRecorded\": " << (state.level5_usedNoops ? "true" : "false") << "\n";
  oss << "  },\n";

  oss << "  \"registeredAppKeys\": [";
  for (size_t i = 0; i < state.registeredAppKeys.size(); ++i) {
    if (i > 0) oss << ", ";
    oss << "\"" << jsonEscape(state.registeredAppKeys[i]) << "\"";
  }
  oss << "],\n";
  oss << "  \"appKeys\": [";
  for (size_t i = 0; i < state.appKeys.size(); ++i) {
    if (i > 0) oss << ", ";
    oss << "\"" << jsonEscape(state.appKeys[i]) << "\"";
  }
  oss << "],\n";
  oss << "  \"invokedAppKey\": \"" << jsonEscape(state.invokedAppKey) << "\",\n";
  oss << "  \"globalEvalError\": \"" << jsonEscape(state.globalEvalError) << "\",\n";
  oss << "  \"runApplicationError\": \"" << jsonEscape(state.runApplicationError) << "\",\n";
  oss << "  \"hasFatalExceptions\": " << (state.hasFatalExceptions ? "true" : "false") << ",\n";

  std::unordered_set<std::string> fullImplemented;
  for (const auto& m : state.implementedModulesHit) {
    if (state.partialModulesHit.count(m) == 0 && state.unavailableModules.count(m) == 0) {
      fullImplemented.insert(m);
    }
  }

  oss << "  \"counts\": {\n";
  oss << "    \"moduleRequests\": " << state.moduleLogs.size() << ",\n";
  oss << "    \"implementedModulesHit\": " << fullImplemented.size() << ",\n";
  oss << "    \"partialModules\": " << state.partialModulesHit.size() << ",\n";
  oss << "    \"unavailableModules\": " << state.unavailableModules.size() << ",\n";
  oss << "    \"unimplementedModules\": " << state.unimplementedModules.size() << ",\n";
  oss << "    \"unimplementedMethods\": " << state.unimplementedMethods.size() << ",\n";
  oss << "    \"noopCalls\": " << state.totalNoopCalls << ",\n";
  oss << "    \"uiCalls\": " << state.uiCalls.size() << ",\n";
  oss << "    \"runApplicationUiCalls\": " << state.runApplicationUiCalls << ",\n";
  oss << "    \"committedRootCount\": " << state.committedRootCount << ",\n";
  oss << "    \"committedNodeCount\": " << countCommittedTreeNodes(state, 1) << ",\n";
  oss << "    \"dispatchedFabricEvents\": " << state.dispatchedFabricEvents << ",\n";
  oss << "    \"jsLogs\": " << state.jsLogs.size() << ",\n";
  oss << "    \"exceptions\": " << state.exceptions.size() << "\n";
  oss << "  },\n";

  auto emitStringSet = [&](const char* key, const std::unordered_set<std::string>& s) {
    std::vector<std::string> sorted(s.begin(), s.end());
    std::sort(sorted.begin(), sorted.end());
    oss << "  \"" << key << "\": [";
    for (size_t i = 0; i < sorted.size(); ++i) {
      if (i > 0) oss << ", ";
      oss << "\"" << jsonEscape(sorted[i]) << "\"";
    }
    oss << "],\n";
  };

  emitStringSet("implementedModulesHit", fullImplemented);
  emitStringSet("partialModules", state.partialModulesHit);
  emitStringSet("unavailableModules", state.unavailableModules);
  emitStringSet("unimplementedModules", state.unimplementedModules);
  emitStringSet("unimplementedMethods", state.unimplementedMethods);

  oss << "  \"noopCalls\": [";
  if (!state.noopCalls.empty()) {
    oss << "\n";
    size_t idx = 0;
    for (const auto& kv : state.noopCalls) {
      const auto& rec = kv.second;
      oss << "    {\"module\":\"" << jsonEscape(rec.module)
          << "\",\"method\":\"" << jsonEscape(rec.method)
          << "\",\"count\":" << rec.count
          << ",\"reason\":\"" << jsonEscape(rec.reason) << "\"}"
          << (++idx < state.noopCalls.size() ? "," : "") << "\n";
    }
    oss << "  ],\n";
  } else {
    oss << "],\n";
  }

  oss << "  \"uiCalls\": [\n";
  for (size_t i = 0; i < state.uiCalls.size(); ++i) {
    const auto& u = state.uiCalls[i];
    oss << "    {\"surface\":\"" << jsonEscape(u.surface)
        << "\",\"phase\":\"" << jsonEscape(u.phase)
        << "\",\"method\":\"" << jsonEscape(u.method)
        << "\",\"args\":\"" << jsonEscape(u.argsSummary) << "\"}"
        << (i + 1 < state.uiCalls.size() ? "," : "") << "\n";
  }
  oss << "  ],\n";

  oss << "  \"exceptions\": [\n";
  for (size_t i = 0; i < state.exceptions.size(); ++i) {
    oss << "    \"" << jsonEscape(state.exceptions[i]) << "\""
        << (i + 1 < state.exceptions.size() ? "," : "") << "\n";
  }
  oss << "  ],\n";
  oss << "  \"systemBoundaryCalls\": [\n";
  if (state.systemBoundary) {
    auto calls = state.systemBoundary->getCallRecords();
    for (size_t i = 0; i < calls.size(); ++i) {
      oss << "    {\"method\":\"" << jsonEscape(calls[i].method)
          << "\",\"args\":\"" << jsonEscape(calls[i].argsSummary)
          << "\",\"outcome\":\"" << jsonEscape(calls[i].outcome) << "\"}"
          << (i + 1 < calls.size() ? "," : "") << "\n";
    }
  }
  oss << "  ]\n";
  oss << "}\n";
  return oss.str();
}

} // namespace openpeach
