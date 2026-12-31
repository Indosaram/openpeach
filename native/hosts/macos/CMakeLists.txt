cmake_minimum_required(VERSION 3.20)
project(openpeach_mac_host VERSION 0.1.0 LANGUAGES CXX OBJCXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_OBJCXX_STANDARD 20)

set(OP_COMPOSITOR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../compositor")
set(OP_COMPOSITOR_BUILD_DIR "${OP_COMPOSITOR_DIR}/build" CACHE PATH "Directory containing libopenpeach_compositor.dylib")

add_executable(openpeach_mac_host OpenPeachMacHost.mm)
target_include_directories(openpeach_mac_host PRIVATE "${OP_COMPOSITOR_DIR}")
target_link_directories(openpeach_mac_host PRIVATE "${OP_COMPOSITOR_BUILD_DIR}")
target_link_libraries(openpeach_mac_host PRIVATE
  openpeach_compositor
  "-framework Cocoa"
  "-framework Metal"
  "-framework QuartzCore"
  "-framework CoreVideo"
)
set_target_properties(openpeach_mac_host PROPERTIES
  COMPILE_FLAGS "-fobjc-arc"
  BUILD_RPATH "${OP_COMPOSITOR_BUILD_DIR}"
)
