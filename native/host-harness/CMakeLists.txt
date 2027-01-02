cmake_minimum_required(VERSION 3.20)

set(OP_COMPOSITOR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../compositor")
set(OP_COMPOSITOR_BUILD_DIR "${OP_COMPOSITOR_DIR}/build" CACHE PATH
    "Directory containing libopenpeach_compositor.{dylib,so}")
set(OP_COMMIT_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../swift/OpenPeachSDK/Sources/OpenPeachCommit/include")

if(APPLE)
  project(openpeach_host_harness VERSION 0.1.0 LANGUAGES CXX OBJCXX)
  set(CMAKE_OBJCXX_STANDARD 20)
  set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
else()
  project(openpeach_host_harness VERSION 0.1.0 LANGUAGES CXX)
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Representative OPCM scene generator (wire format from OpenPeachCommit).
add_executable(op_make_scene op_make_scene.cpp)
target_include_directories(op_make_scene PRIVATE "${OP_COMMIT_INCLUDE_DIR}")

if(APPLE)
  # Frame-loop display-clock probe: drives op_frame_loop_step from a real
  # CAMetalLayer CADisplayLink (macOS 14+), presents via the zero-copy Metal
  # drawable path, writes per-tick pacing JSONL + a representative-scene PNG.
  add_executable(op_frame_loop_probe op_frame_loop_probe.mm)
  target_include_directories(op_frame_loop_probe PRIVATE "${OP_COMPOSITOR_DIR}")
  target_link_directories(op_frame_loop_probe PRIVATE "${OP_COMPOSITOR_BUILD_DIR}")
  target_link_libraries(op_frame_loop_probe PRIVATE
    openpeach_compositor
    "-framework Cocoa"
    "-framework Metal"
    "-framework QuartzCore"
  )
  set_target_properties(op_frame_loop_probe PROPERTIES
    COMPILE_FLAGS "-fobjc-arc"
    BUILD_RPATH "${OP_COMPOSITOR_BUILD_DIR}"
  )

  # Cold-start-to-first-frame probe (peach-feature-parity todo 6a). One
  # process = one cold-start measurement: START = main() entry on
  # mach_continuous_time, END = first CAMetalDrawable presented on the display
  # clock (MTLCommandBuffer.addPresentedHandler -> drawable.presentedTime),
  # corroborated externally by os_signpost interval "cold_start" in subsystem
  # dev.openpeach.coldstart. Pairs with run-cold-start.sh (N fresh processes +
  # per-run user Metal shader-cache clearing + p50/p95/p99 distribution).
  add_executable(op_cold_start_probe op_cold_start_probe.mm)
  target_include_directories(op_cold_start_probe PRIVATE "${OP_COMPOSITOR_DIR}")
  target_link_directories(op_cold_start_probe PRIVATE "${OP_COMPOSITOR_BUILD_DIR}")
  target_link_libraries(op_cold_start_probe PRIVATE
    openpeach_compositor
    "-framework Cocoa"
    "-framework Metal"
    "-framework QuartzCore"
  )
  set_target_properties(op_cold_start_probe PROPERTIES
    COMPILE_FLAGS "-fobjc-arc"
    BUILD_RPATH "${OP_COMPOSITOR_BUILD_DIR}"
  )

  # Static self-check that the iOS host TU still compiles standalone against the
  # compositor headers it bridges to (same defines as hosts/ios/project.yml).
  add_library(op_ios_host_frame_loop_check OBJECT ../compositor/op_frame_loop.cpp)
  target_include_directories(op_ios_host_frame_loop_check PRIVATE "${OP_COMPOSITOR_DIR}" "${OP_COMMIT_INCLUDE_DIR}")
  target_compile_definitions(op_ios_host_frame_loop_check PRIVATE OP_FRAME_LOOP_STANDALONE=1)
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
  # Linux host: drives op_frame_loop_step on the EGL/surfaceless path with no
  # display clock (headless); per-frame timestamps + PNG of the same scene.
  add_executable(openpeach_linux_host ../hosts/linux/openpeach_linux_host.cpp)
  target_include_directories(openpeach_linux_host PRIVATE "${OP_COMPOSITOR_DIR}")
  target_link_directories(openpeach_linux_host PRIVATE "${OP_COMPOSITOR_BUILD_DIR}")
  target_link_libraries(openpeach_linux_host PRIVATE openpeach_compositor)
  set_target_properties(openpeach_linux_host PROPERTIES
    BUILD_RPATH "${OP_COMPOSITOR_BUILD_DIR}"
  )
endif()
