#pragma once

#include "host_state.h"
#include "native_module_registry.h"

namespace openpeach {

void installReactNativeGlobals(jsi::Runtime& rt, HostState& state, NativeModuleRegistry& registry);
void drainTimers(jsi::Runtime& rt, HostState& state, int maxTicks);
jsi::Value findAppRegistry(jsi::Runtime& rt);

} // namespace openpeach
