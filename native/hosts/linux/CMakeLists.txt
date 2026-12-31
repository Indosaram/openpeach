cmake_minimum_required(VERSION 3.20)
project(openpeach_linux_host VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(OP_COMPOSITOR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../compositor")
set(OP_COMPOSITOR_BUILD_DIR "${OP_COMPOSITOR_DIR}/build" CACHE PATH "Directory containing libopenpeach_compositor")

add_executable(openpeach_linux_host openpeach_linux_host.cpp)
target_include_directories(openpeach_linux_host PRIVATE "${OP_COMPOSITOR_DIR}")
target_link_directories(openpeach_linux_host PRIVATE "${OP_COMPOSITOR_BUILD_DIR}")
target_link_libraries(openpeach_linux_host PRIVATE openpeach_compositor)
set_target_properties(openpeach_linux_host PROPERTIES
  BUILD_RPATH "${OP_COMPOSITOR_BUILD_DIR}"
)
