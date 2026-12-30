cmake_minimum_required(VERSION 3.16)
project(openpeach_engine VERSION 0.2.0 LANGUAGES CXX)

if(NOT CMAKE_CONFIGURATION_TYPES AND NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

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
  LIBRARY_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
  ARCHIVE_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
)

target_compile_definitions(openpeach_engine PRIVATE
  OPENPEACH_ENGINE_EXPORTS
  $<$<NOT:$<CONFIG:Debug>>:NDEBUG>
)

target_include_directories(openpeach_engine PUBLIC
  "${CMAKE_CURRENT_SOURCE_DIR}"
)

if (MSVC)
  target_compile_options(openpeach_engine PRIVATE $<$<NOT:$<CONFIG:Debug>>:/O2> /utf-8)
elseif (CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(openpeach_engine PRIVATE
    -O3
    -Wall
    -Wextra
    -Wpedantic
  )
endif()
