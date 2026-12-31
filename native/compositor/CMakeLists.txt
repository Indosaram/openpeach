cmake_minimum_required(VERSION 3.20)
project(openpeach_compositor VERSION 0.1.0 LANGUAGES CXX)

if(APPLE)
  enable_language(OBJCXX)
endif()

if(NOT CMAKE_CONFIGURATION_TYPES AND NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
  set(CMAKE_OBJCXX_STANDARD 20)
  set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
endif()

set(SKIA_DIR "" CACHE PATH "Path to unpacked prebuilt Skia directory (from scripts/fetch-skia.ts)")
if(NOT SKIA_DIR)
  if(DEFINED ENV{SKIA_DIR} AND NOT "$ENV{SKIA_DIR}" STREQUAL "")
    set(SKIA_DIR "$ENV{SKIA_DIR}")
  else()
    file(GLOB _SKIA_CANDIDATES "${CMAKE_CURRENT_SOURCE_DIR}/../../.cache/skia/*")
    foreach(_cand IN LISTS _SKIA_CANDIDATES)
      if(IS_DIRECTORY "${_cand}/include" AND IS_DIRECTORY "${_cand}/out")
        set(SKIA_DIR "${_cand}")
        break()
      endif()
    endforeach()
  endif()
endif()

if(NOT SKIA_DIR OR NOT EXISTS "${SKIA_DIR}/include")
  message(FATAL_ERROR "SKIA_DIR must be set (run `bun run scripts/fetch-skia.ts --print-dir` and pass -DSKIA_DIR=...).")
endif()

# Locate prebuilt Skia library directory inside SKIA_DIR.
set(_SKIA_LIB_CANDIDATES
  "${SKIA_DIR}/out/Release-macos-arm64"
  "${SKIA_DIR}/out/Release-linux-x64"
  "${SKIA_DIR}/out/Release-linux-arm64"
  "${SKIA_DIR}/out/Release-windows-x64"
  "${SKIA_DIR}/out/Release-windows-arm64"
  "${SKIA_DIR}/out/Release"
  "${SKIA_DIR}/lib"
)
set(SKIA_LIB_DIR "")
foreach(_cand IN LISTS _SKIA_LIB_CANDIDATES)
  if(EXISTS "${_cand}/libskia.a" OR EXISTS "${_cand}/skia.lib")
    set(SKIA_LIB_DIR "${_cand}")
    break()
  endif()
endforeach()

if(NOT SKIA_LIB_DIR)
  file(GLOB _skia_glob "${SKIA_DIR}/out/*/libskia.a" "${SKIA_DIR}/out/*/skia.lib")
  if(_skia_glob)
    list(GET _skia_glob 0 _first_libskia)
    get_filename_component(SKIA_LIB_DIR "${_first_libskia}" DIRECTORY)
  endif()
endif()

if(NOT SKIA_LIB_DIR)
  message(FATAL_ERROR "Could not locate libskia.a or skia.lib under SKIA_DIR=${SKIA_DIR}")
endif()
message(STATUS "Using Skia headers: ${SKIA_DIR}")
message(STATUS "Using Skia libraries: ${SKIA_LIB_DIR}")

function(op_find_skia_lib out_var lib_name required)
  find_library(${out_var}
    NAMES "${lib_name}" "lib${lib_name}.a" "${lib_name}.lib" "lib${lib_name}.lib"
    PATHS "${SKIA_LIB_DIR}"
    NO_DEFAULT_PATH
  )
  if(${required} AND NOT ${out_var})
    message(FATAL_ERROR "Required Skia library '${lib_name}' not found in ${SKIA_LIB_DIR}")
  endif()
endfunction()

# Required common Skia libraries: skia, skparagraph, skshaper, skunicode/ICU, harfbuzz
op_find_skia_lib(SKIA_LIB_SKIA           skia           TRUE)
op_find_skia_lib(SKIA_LIB_SKPARAGRAPH    skparagraph    TRUE)
op_find_skia_lib(SKIA_LIB_SKSHAPER       skshaper       TRUE)
op_find_skia_lib(SKIA_LIB_SKUNICODE_ICU  skunicode_icu  TRUE)
op_find_skia_lib(SKIA_LIB_SKUNICODE_CORE skunicode_core FALSE)
op_find_skia_lib(SKIA_LIB_ICU            icu            TRUE)
op_find_skia_lib(SKIA_LIB_HARFBUZZ       harfbuzz       TRUE)
op_find_skia_lib(SKIA_LIB_FREETYPE2      freetype2      FALSE)

set(SKIA_EXTRA_LIBS "")
if(SKIA_LIB_FREETYPE2)
  list(APPEND SKIA_EXTRA_LIBS "${SKIA_LIB_FREETYPE2}")
endif()
foreach(_extra IN ITEMS
  skcms
  png
  zlib
  webp
  webp_sse41
  jpeg
  jpeg12
  jpeg16
  wuffs
  expat
  bentleyottmann
  svg
  skresources
  sksg
  jsonreader
  dng_sdk
  piex
)
  op_find_skia_lib(_extra_path ${_extra} FALSE)
  if(_extra_path)
    list(APPEND SKIA_EXTRA_LIBS "${_extra_path}")
  endif()
  unset(_extra_path CACHE)
endforeach()

option(OPENPEACH_USE_GRAPHITE_DAWN "Build optional Skia Graphite + Dawn WebGPU backend" OFF)
set(DAWN_DIR "" CACHE PATH "Optional path to Dawn WebGPU installation (include + lib)")

set(OP_GRAPHITE_DAWN_ENABLED OFF)
set(OP_DAWN_INCLUDE_DIRS "")
set(OP_DAWN_LINK_LIBS "")
if(OPENPEACH_USE_GRAPHITE_DAWN)
  set(_DAWN_SEARCH_ROOTS "")
  if(DAWN_DIR)
    list(APPEND _DAWN_SEARCH_ROOTS "${DAWN_DIR}")
  elseif(DEFINED ENV{DAWN_DIR} AND NOT "$ENV{DAWN_DIR}" STREQUAL "")
    list(APPEND _DAWN_SEARCH_ROOTS "$ENV{DAWN_DIR}")
  endif()
  list(APPEND _DAWN_SEARCH_ROOTS
    "${SKIA_DIR}/third_party/externals/dawn"
    "${CMAKE_CURRENT_SOURCE_DIR}/../../.cache/dawn"
  )

  find_path(DAWN_INCLUDE_DIR
    NAMES webgpu/webgpu_cpp.h
    PATHS ${_DAWN_SEARCH_ROOTS}
    PATH_SUFFIXES include out/include
  )
  find_library(DAWN_WEBGPU_LIB
    NAMES webgpu_dawn dawn_native
    PATHS ${_DAWN_SEARCH_ROOTS} "${SKIA_LIB_DIR}"
    PATH_SUFFIXES lib out/Release out/lib
  )
  find_library(DAWN_PROC_LIB
    NAMES dawn_proc
    PATHS ${_DAWN_SEARCH_ROOTS} "${SKIA_LIB_DIR}"
    PATH_SUFFIXES lib out/Release out/lib
  )

  if(DAWN_INCLUDE_DIR AND DAWN_WEBGPU_LIB)
    set(OP_GRAPHITE_DAWN_ENABLED ON)
    list(APPEND OP_DAWN_INCLUDE_DIRS "${DAWN_INCLUDE_DIR}")
    list(APPEND OP_DAWN_LINK_LIBS "${DAWN_WEBGPU_LIB}")
    if(DAWN_PROC_LIB)
      list(APPEND OP_DAWN_LINK_LIBS "${DAWN_PROC_LIB}")
    endif()
    message(STATUS "Graphite + Dawn enabled: include=${DAWN_INCLUDE_DIR}, libs=${OP_DAWN_LINK_LIBS}")
  else()
    message(WARNING "OPENPEACH_USE_GRAPHITE_DAWN=ON requested, but Dawn headers/libraries were not found (set -DDAWN_DIR=...). Building without Graphite Dawn.")
  endif()
endif()

set(OP_COMPOSITOR_SOURCES
  op_compositor.h
  op_backdrop_materials.h
  op_backend.h
  op_3d_renderer.h
  op_gles3.h
  op_frame_loop.h
  op_compositor.cpp
  op_backend_cpu.cpp
  op_backend_dawn.cpp
  op_3d_renderer.cpp
  op_gles3.cpp
  op_frame_loop.cpp
)

if(APPLE)
  list(APPEND OP_COMPOSITOR_SOURCES op_backend_metal.mm)
elseif(UNIX)
  list(APPEND OP_COMPOSITOR_SOURCES op_backend_linux.cpp)
endif()

add_library(openpeach_compositor SHARED ${OP_COMPOSITOR_SOURCES})

set_target_properties(openpeach_compositor PROPERTIES
  CXX_VISIBILITY_PRESET hidden
  VISIBILITY_INLINES_HIDDEN ON
  LIBRARY_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
  ARCHIVE_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
)

target_include_directories(openpeach_compositor
  PUBLIC
    "${CMAKE_CURRENT_SOURCE_DIR}"
  PRIVATE
    "${SKIA_DIR}"
    "${SKIA_DIR}/include"
    "${CMAKE_CURRENT_SOURCE_DIR}/../../swift/OpenPeachSDK/Sources/OpenPeachCommit/include"
    ${OP_DAWN_INCLUDE_DIRS}
)

target_compile_definitions(openpeach_compositor PRIVATE
  OPENPEACH_COMPOSITOR_EXPORTS
  SK_GANESH
  SK_SHAPER_HARFBUZZ_AVAILABLE
  SK_UNICODE_ICU_IMPLEMENTATION
  $<$<BOOL:${OP_GRAPHITE_DAWN_ENABLED}>:OPENPEACH_GRAPHITE_DAWN=1>
  $<$<BOOL:${OP_GRAPHITE_DAWN_ENABLED}>:SK_GRAPHITE>
  $<$<BOOL:${OP_GRAPHITE_DAWN_ENABLED}>:SK_DAWN>
  $<$<NOT:$<CONFIG:Debug>>:NDEBUG>
  $<$<NOT:$<CONFIG:Debug>>:SK_RELEASE>
)

if(APPLE)
  target_compile_definitions(openpeach_compositor PRIVATE
    SK_BUILD_FOR_MAC
    SK_METAL
  )
  set_source_files_properties(op_backend_metal.mm PROPERTIES
    COMPILE_FLAGS "-fobjc-arc"
  )
elseif(WIN32)
  target_compile_definitions(openpeach_compositor PRIVATE
    SK_BUILD_FOR_WIN
    NOMINMAX
    WIN32_LEAN_AND_MEAN
  )
elseif(UNIX)
  target_compile_definitions(openpeach_compositor PRIVATE
    SK_BUILD_FOR_UNIX
  )
endif()

set(SKIA_CORE_LINK_LIBS
  "${SKIA_LIB_SKPARAGRAPH}"
  "${SKIA_LIB_SKSHAPER}"
  "${SKIA_LIB_SKUNICODE_ICU}"
)
if(SKIA_LIB_SKUNICODE_CORE)
  list(APPEND SKIA_CORE_LINK_LIBS "${SKIA_LIB_SKUNICODE_CORE}")
endif()
list(APPEND SKIA_CORE_LINK_LIBS
  "${SKIA_LIB_SKIA}"
  "${SKIA_LIB_HARFBUZZ}"
  "${SKIA_LIB_ICU}"
  ${SKIA_EXTRA_LIBS}
)

if(APPLE)
  target_link_libraries(openpeach_compositor PRIVATE
    ${SKIA_CORE_LINK_LIBS}
    ${OP_DAWN_LINK_LIBS}
    "-framework Metal"
    "-framework QuartzCore"
    "-framework CoreText"
    "-framework CoreGraphics"
    "-framework Foundation"
    "-framework CoreFoundation"
    "-framework ApplicationServices"
  )
elseif(WIN32)
  target_link_libraries(openpeach_compositor PRIVATE
    ${SKIA_CORE_LINK_LIBS}
    ${OP_DAWN_LINK_LIBS}
    gdi32
    user32
    usp10
    ole32
    dwrite
    fontsub
    opengl32
  )
  if(EXISTS "${SKIA_LIB_DIR}/icudtl.dat")
    configure_file("${SKIA_LIB_DIR}/icudtl.dat" "${CMAKE_BINARY_DIR}/icudtl.dat" COPYONLY)
    add_custom_command(TARGET openpeach_compositor POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${SKIA_LIB_DIR}/icudtl.dat"
        "${CMAKE_BINARY_DIR}/icudtl.dat"
      COMMENT "Copying Skia icudtl.dat alongside openpeach_compositor.dll"
    )
  endif()
elseif(UNIX)
  find_package(PkgConfig QUIET)
  find_library(VULKAN_LIB NAMES vulkan)
  find_path(VULKAN_INCLUDE_DIR NAMES vulkan/vulkan.h)
  find_library(EGL_LIB NAMES EGL)
  find_path(EGL_INCLUDE_DIR NAMES EGL/egl.h)
  find_library(OPENGL_GL_LIB NAMES GL)
  if(PkgConfig_FOUND)
    if(NOT SKIA_LIB_FREETYPE2)
      pkg_check_modules(FREETYPE REQUIRED freetype2)
    endif()
    pkg_check_modules(FONTCONFIG REQUIRED fontconfig)
  else()
    if(NOT SKIA_LIB_FREETYPE2)
      find_library(FREETYPE_LIBRARIES NAMES freetype REQUIRED)
      find_path(FREETYPE_INCLUDE_DIRS NAMES ft2build.h PATH_SUFFIXES freetype2 REQUIRED)
    endif()
    find_library(FONTCONFIG_LIBRARIES NAMES fontconfig REQUIRED)
    find_path(FONTCONFIG_INCLUDE_DIRS NAMES fontconfig/fontconfig.h REQUIRED)
  endif()
  find_package(Threads REQUIRED)

  # Prebuilt Linux Skia archives (e.g. JetBrains skia-pack) may omit Vulkan/EGL
  # Ganesh backends and compile with `_GLIBCXX_USE_CXX11_ABI=0 -fno-rtti`.
  # Probe actual symbols so our C++ ABI and enabled backends match libskia.a.
  set(SKIA_HAS_VULKAN FALSE)
  set(SKIA_HAS_EGL FALSE)
  set(SKIA_NEEDS_OLD_CXX_ABI FALSE)
  find_program(OP_NM_EXECUTABLE nm)
  if(OP_NM_EXECUTABLE AND SKIA_LIB_SKIA)
    execute_process(
      COMMAND "${OP_NM_EXECUTABLE}" -g --defined-only -C "${SKIA_LIB_SKIA}"
      OUTPUT_VARIABLE _SKIA_DEFINED_SYMS
      ERROR_QUIET
      RESULT_VARIABLE _SKIA_NM_RC
    )
    if(_SKIA_NM_RC EQUAL 0)
      string(FIND "${_SKIA_DEFINED_SYMS}" "GrDirectContexts::MakeVulkan(" _VK_SYM_POS)
      if(NOT _VK_SYM_POS EQUAL -1)
        set(SKIA_HAS_VULKAN TRUE)
      endif()
      string(FIND "${_SKIA_DEFINED_SYMS}" "GrGLInterfaces::MakeEGL(" _EGL_SYM_POS)
      if(NOT _EGL_SYM_POS EQUAL -1)
        set(SKIA_HAS_EGL TRUE)
      endif()
    endif()
  endif()
  if(OP_NM_EXECUTABLE AND SKIA_LIB_SKPARAGRAPH)
    execute_process(
      COMMAND "${OP_NM_EXECUTABLE}" -g "${SKIA_LIB_SKPARAGRAPH}"
      OUTPUT_VARIABLE _SKIA_PARA_SYMS
      ERROR_QUIET
      RESULT_VARIABLE _SKIA_PARA_NM_RC
    )
    if(_SKIA_PARA_NM_RC EQUAL 0)
      string(FIND "${_SKIA_PARA_SYMS}" "__cxx11" _SKIA_CXX11_POS)
      string(REGEX MATCH "(NSs|RKSs|PSs|St6vectorISs)" _SKIA_OLD_SS_MATCH "${_SKIA_PARA_SYMS}")
      if(_SKIA_CXX11_POS EQUAL -1 AND _SKIA_OLD_SS_MATCH)
        set(SKIA_NEEDS_OLD_CXX_ABI TRUE)
      endif()
    endif()
  endif()

  if(SKIA_NEEDS_OLD_CXX_ABI)
    target_compile_definitions(openpeach_compositor PRIVATE _GLIBCXX_USE_CXX11_ABI=0)
    target_compile_options(openpeach_compositor PRIVATE -fno-rtti)
  endif()

  set(LINUX_SYS_LIBS "")
  if(VULKAN_LIB AND VULKAN_INCLUDE_DIR AND SKIA_HAS_VULKAN)
    target_include_directories(openpeach_compositor PRIVATE "${VULKAN_INCLUDE_DIR}")
    target_compile_definitions(openpeach_compositor PRIVATE SK_VULKAN OP_COMP_HAS_VULKAN)
    list(APPEND LINUX_SYS_LIBS "${VULKAN_LIB}")
  endif()
  if(EGL_LIB AND EGL_INCLUDE_DIR AND SKIA_HAS_EGL)
    target_include_directories(openpeach_compositor PRIVATE "${EGL_INCLUDE_DIR}")
    target_compile_definitions(openpeach_compositor PRIVATE SK_GL OP_COMP_HAS_EGL)
    list(APPEND LINUX_SYS_LIBS "${EGL_LIB}")
  endif()
  if(OPENGL_GL_LIB)
    list(APPEND LINUX_SYS_LIBS "${OPENGL_GL_LIB}")
  endif()
  message(STATUS "Linux Skia config: old_cxx_abi=${SKIA_NEEDS_OLD_CXX_ABI}, bundled_freetype=${SKIA_LIB_FREETYPE2}, Vulkan=${SKIA_HAS_VULKAN}, EGL=${SKIA_HAS_EGL}")
  target_include_directories(openpeach_compositor PRIVATE
    ${FONTCONFIG_INCLUDE_DIRS}
  )
  if(NOT SKIA_LIB_FREETYPE2)
    target_include_directories(openpeach_compositor PRIVATE ${FREETYPE_INCLUDE_DIRS})
    list(APPEND LINUX_SYS_LIBS ${FREETYPE_LIBRARIES})
  endif()
  list(APPEND LINUX_SYS_LIBS ${FONTCONFIG_LIBRARIES})

  target_link_options(openpeach_compositor PRIVATE "-Wl,--exclude-libs,ALL")
  target_link_libraries(openpeach_compositor PRIVATE
    "-Wl,--start-group"
    ${SKIA_CORE_LINK_LIBS}
    "-Wl,--end-group"
    ${OP_DAWN_LINK_LIBS}
    ${LINUX_SYS_LIBS}
    Threads::Threads
    dl
    m
  )
endif()

if(MSVC)
  # JetBrains prebuilt skia.lib on Windows is compiled with /MT (MT_StaticRelease).
  set_target_properties(openpeach_compositor PROPERTIES
    MSVC_RUNTIME_LIBRARY "MultiThreaded"
  )
  target_compile_options(openpeach_compositor PRIVATE
    $<$<NOT:$<CONFIG:Debug>>:/O2>
    /utf-8
    /bigobj
  )
elseif(CMAKE_CXX_COMPILER_ID MATCHES "Clang|GNU")
  target_compile_options(openpeach_compositor PRIVATE
    -O3
    -Wall
    -Wextra
    -Wno-unused-parameter
  )
endif()

# Native C++ CTest unit tests
include(CTest)
enable_testing()

add_executable(op_compositor_tests
  tests/op_compositor_test.cpp
)
target_include_directories(op_compositor_tests PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}"
  "${CMAKE_CURRENT_SOURCE_DIR}/../../swift/OpenPeachSDK/Sources/OpenPeachCommit/include"
)
target_link_libraries(op_compositor_tests PRIVATE openpeach_compositor)
set_target_properties(op_compositor_tests PROPERTIES
  BUILD_RPATH "${CMAKE_BINARY_DIR}"
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}>"
)
if(MSVC)
  set_target_properties(op_compositor_tests PROPERTIES
    MSVC_RUNTIME_LIBRARY "MultiThreaded"
  )
endif()

add_test(NAME compositor_happy_path COMMAND op_compositor_tests)

add_test(NAME compositor_cpu_backend COMMAND op_compositor_tests)
set_tests_properties(compositor_cpu_backend PROPERTIES
  ENVIRONMENT "OPENPEACH_COMPOSITOR_BACKEND=cpu"
)
