/*
 * OpenPeachRNDeviceModule.c
 *
 * Real C native TurboModule / Expo native module source compiled with `clang`
 * into a macOS `.dylib` and invoked from `@openpeach/react-native` via `bun:ffi`.
 *
 * Exposes:
 *  - Device identity & OS metadata (model, OS name, OS version)
 *  - Logical screen dimensions, pixel scale, and physical pixel dimensions
 *  - Native callback / handle registry with stable handle IDs & invocation counters
 */

#include <stdint.h>
#include <string.h>

#if defined(_WIN32)
  #define OP_RN_EXPORT __declspec(dllexport)
#else
  #define OP_RN_EXPORT __attribute__((visibility("default")))
#endif

#define OP_RN_MAX_CALLBACKS 256
#define OP_RN_MAX_NAME_LEN 128

typedef struct {
  int32_t handle_id;
  int32_t invocations;
  int32_t last_arg;
  char name[OP_RN_MAX_NAME_LEN];
} OpRnCallbackEntry;

static OpRnCallbackEntry g_callbacks[OP_RN_MAX_CALLBACKS];
static int32_t g_callback_count = 0;

static const char* OP_MODULE_NAME = "OpenPeachDeviceModule";
static const char* OP_DEVICE_MODEL = "iPhone 17";
static const char* OP_OS_NAME = "iOS";
static const char* OP_OS_VERSION = "27.2";

OP_RN_EXPORT int32_t op_rn_module_abi_version(void) {
  return 1;
}

OP_RN_EXPORT const char* op_rn_device_module_name(void) {
  return OP_MODULE_NAME;
}

OP_RN_EXPORT const char* op_rn_device_model(void) {
  return OP_DEVICE_MODEL;
}

OP_RN_EXPORT const char* op_rn_device_os_name(void) {
  return OP_OS_NAME;
}

OP_RN_EXPORT const char* op_rn_device_os_version(void) {
  return OP_OS_VERSION;
}

OP_RN_EXPORT double op_rn_device_screen_width(void) {
  return 402.0;
}

OP_RN_EXPORT double op_rn_device_screen_height(void) {
  return 874.0;
}

OP_RN_EXPORT double op_rn_device_screen_scale(void) {
  return 3.0;
}

OP_RN_EXPORT int32_t op_rn_device_pixel_width(void) {
  return 1206;
}

OP_RN_EXPORT int32_t op_rn_device_pixel_height(void) {
  return 2622;
}

OP_RN_EXPORT int32_t op_rn_register_callback_handle(const char* name) {
  if (!name || name[0] == '\0') {
    return -1;
  }

  for (int32_t i = 0; i < g_callback_count; i++) {
    if (strncmp(g_callbacks[i].name, name, OP_RN_MAX_NAME_LEN - 1) == 0) {
      return g_callbacks[i].handle_id;
    }
  }

  if (g_callback_count >= OP_RN_MAX_CALLBACKS) {
    return -2;
  }

  int32_t idx = g_callback_count++;
  g_callbacks[idx].handle_id = idx + 1;
  g_callbacks[idx].invocations = 0;
  g_callbacks[idx].last_arg = 0;
  strncpy(g_callbacks[idx].name, name, OP_RN_MAX_NAME_LEN - 1);
  g_callbacks[idx].name[OP_RN_MAX_NAME_LEN - 1] = '\0';

  return g_callbacks[idx].handle_id;
}

OP_RN_EXPORT int32_t op_rn_invoke_callback_handle(int32_t handle_id, int32_t arg) {
  if (handle_id <= 0 || handle_id > g_callback_count) {
    return -1;
  }
  OpRnCallbackEntry* entry = &g_callbacks[handle_id - 1];
  entry->invocations += 1;
  entry->last_arg = arg;
  return entry->invocations;
}

OP_RN_EXPORT int32_t op_rn_get_callback_invocations(int32_t handle_id) {
  if (handle_id <= 0 || handle_id > g_callback_count) {
    return -1;
  }
  return g_callbacks[handle_id - 1].invocations;
}

OP_RN_EXPORT int32_t op_rn_get_callback_last_arg(int32_t handle_id) {
  if (handle_id <= 0 || handle_id > g_callback_count) {
    return -1;
  }
  return g_callbacks[handle_id - 1].last_arg;
}

OP_RN_EXPORT int32_t op_rn_callback_count(void) {
  return g_callback_count;
}

OP_RN_EXPORT void op_rn_reset_callbacks(void) {
  memset(g_callbacks, 0, sizeof(g_callbacks));
  g_callback_count = 0;
}
