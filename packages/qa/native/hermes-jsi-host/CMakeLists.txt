cmake_minimum_required(VERSION 3.20)
project(openpeach_hermes_jsi_host LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
  enable_language(OBJCXX)
  set(CMAKE_OBJCXX_STANDARD 20)
  set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
endif()

set(HERMES_SRC_DIR "" CACHE PATH "Path to facebook/hermes source tree")
set(HERMES_BUILD_DIR "" CACHE PATH "Path to built facebook/hermes build directory")

if(NOT HERMES_SRC_DIR OR NOT EXISTS "${HERMES_SRC_DIR}/API/hermes/hermes.h")
  message(FATAL_ERROR "HERMES_SRC_DIR must point to a facebook/hermes checkout containing API/hermes/hermes.h")
endif()

if(NOT HERMES_BUILD_DIR)
  message(FATAL_ERROR "HERMES_BUILD_DIR must point to a built facebook/hermes build directory")
endif()

find_library(HERMESVM_LIB
  NAMES hermesvm
  PATHS "${HERMES_BUILD_DIR}/lib"
  PATH_SUFFIXES Release RelWithDebInfo Debug
  NO_DEFAULT_PATH
  REQUIRED
)

find_library(JSI_LIB
  NAMES jsi
  PATHS "${HERMES_BUILD_DIR}/jsi"
  PATH_SUFFIXES Release RelWithDebInfo Debug
  NO_DEFAULT_PATH
  REQUIRED
)

find_package(SQLite3 REQUIRED)
find_package(CURL REQUIRED)
if(NOT APPLE)
  find_package(OpenSSL REQUIRED)
endif()

set(EMBEDDED_JS_HEADER "${CMAKE_CURRENT_BINARY_DIR}/generated/embedded_js_gen.h")
file(GLOB EMBEDDED_JS_SOURCES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/src/js/*.js")

add_custom_command(
  OUTPUT "${EMBEDDED_JS_HEADER}"
  COMMAND ${CMAKE_COMMAND}
    -DOUTPUT=${EMBEDDED_JS_HEADER}
    -DINPUT_DIR=${CMAKE_CURRENT_SOURCE_DIR}/src/js
    -P ${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_js.cmake
  DEPENDS
    ${EMBEDDED_JS_SOURCES}
    "${CMAKE_CURRENT_SOURCE_DIR}/cmake/embed_js.cmake"
  COMMENT "Embedding JS bootstrap files into embedded_js_gen.h"
)

if(APPLE)
  set(SYSTEM_BRIDGE_SRC src/macos_system_bridge.mm)
  set_source_files_properties(src/macos_system_bridge.mm PROPERTIES
    COMPILE_FLAGS "-fobjc-arc"
  )
else()
  set(SYSTEM_BRIDGE_SRC src/portable_system_bridge.cpp)
endif()

add_executable(openpeach-hermes-jsi-host
  src/main.cpp
  src/host_state.cpp
  src/fabric_ui_manager.cpp
  src/core_modules.cpp
  src/network_modules.cpp
  src/storage_crypto_modules.cpp
  src/device_ui_modules.cpp
  src/third_party_modules.cpp
  ${SYSTEM_BRIDGE_SRC}
  src/runtime_setup.cpp
  src/report.cpp
  "${EMBEDDED_JS_HEADER}"
)

target_include_directories(openpeach-hermes-jsi-host PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/src"
  "${CMAKE_CURRENT_BINARY_DIR}/generated"
  "${HERMES_SRC_DIR}/API"
  "${HERMES_SRC_DIR}/API/jsi"
  "${HERMES_SRC_DIR}/public"
  "${HERMES_BUILD_DIR}/lib/config"
)

target_link_libraries(openpeach-hermes-jsi-host PRIVATE
  "${HERMESVM_LIB}"
  "${JSI_LIB}"
  SQLite::SQLite3
  CURL::libcurl
)

if(APPLE)
  target_link_libraries(openpeach-hermes-jsi-host PRIVATE
    "-framework AppKit"
    "-framework AudioToolbox"
    "-framework AuthenticationServices"
    "-framework AVFoundation"
    "-framework CoreAudio"
    "-framework CoreGraphics"
    "-framework CoreText"
    "-framework Foundation"
    "-framework ImageIO"
    "-framework IOKit"
    "-framework UniformTypeIdentifiers"
    "-framework UserNotifications"
    "-framework WebKit"
  )
else()
  target_link_libraries(openpeach-hermes-jsi-host PRIVATE OpenSSL::Crypto)
  if(WIN32)
    target_compile_definitions(openpeach-hermes-jsi-host PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    if(MSVC)
      target_compile_options(openpeach-hermes-jsi-host PRIVATE /utf-8 /bigobj)
    endif()
    target_link_libraries(openpeach-hermes-jsi-host PRIVATE ws2_32 iphlpapi psapi bcrypt)
  endif()
endif()

set_target_properties(openpeach-hermes-jsi-host PROPERTIES
  BUILD_RPATH "${HERMES_BUILD_DIR}/lib;${HERMES_BUILD_DIR}/jsi"
  INSTALL_RPATH "${HERMES_BUILD_DIR}/lib;${HERMES_BUILD_DIR}/jsi"
)

if(WIN32)
  # Copy built Hermes/JSI runtime DLLs next to the executable when present on Windows.
  foreach(_dll_dir IN ITEMS "${HERMES_BUILD_DIR}/lib" "${HERMES_BUILD_DIR}/lib/Release" "${HERMES_BUILD_DIR}/jsi" "${HERMES_BUILD_DIR}/jsi/Release")
    foreach(_dll_name IN ITEMS "hermesvm.dll" "jsi.dll")
      if(EXISTS "${_dll_dir}/${_dll_name}")
        add_custom_command(TARGET openpeach-hermes-jsi-host POST_BUILD
          COMMAND ${CMAKE_COMMAND} -E copy_if_different
            "${_dll_dir}/${_dll_name}"
            "$<TARGET_FILE_DIR:openpeach-hermes-jsi-host>"
          VERBATIM
        )
      endif()
    endforeach()
  endforeach()
endif()
