#pragma once

#include "host_state.h"

#include <cstdint>
#include <string>

namespace openpeach {

std::string buildJsonReport(const HostState& state, uint32_t hermesHbcVersion);

} // namespace openpeach
