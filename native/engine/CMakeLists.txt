cmake_minimum_required(VERSION 3.16)
project(openpeach_engine VERSION 0.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(openpeach_engine SHARED
  openpeach_engine.cpp
  openpeach_engine.hpp
)

set_target_properties(openpeach_engine PROPERTIES
  CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
)

target_include_directories(openpeach_engine PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}"
)

if (CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(openpeach_engine PRIVATE
    -O3
    -Wall
    -Wextra
    -Wpedantic
  )
endif()
