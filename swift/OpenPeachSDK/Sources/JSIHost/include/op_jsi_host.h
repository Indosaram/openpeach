#ifndef OPENPEACH_JSI_HOST_H
#define OPENPEACH_JSI_HOST_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(__wasm__)
#define OP_JSI_IMPORT(name) __attribute__((import_module("op_jsi"), import_name(name)))
#define OP_JSI_EXPORT(name) __attribute__((export_name(name)))
#else
#define OP_JSI_IMPORT(name)
#define OP_JSI_EXPORT(name)
#endif

/* Reserved static handle IDs shared between JS host slab and Wasm C++ runtime */
enum {
    OP_JSI_HANDLE_UNDEFINED = 0,
    OP_JSI_HANDLE_NULL      = 1,
    OP_JSI_HANDLE_FALSE     = 2,
    OP_JSI_HANDLE_TRUE      = 3,
    OP_JSI_HANDLE_GLOBAL    = 4
};

/* Value kinds returned by op_jsi_value_kind */
enum {
    OP_JSI_KIND_UNDEFINED = 0,
    OP_JSI_KIND_NULL      = 1,
    OP_JSI_KIND_BOOL      = 2,
    OP_JSI_KIND_NUMBER    = 3,
    OP_JSI_KIND_STRING    = 4,
    OP_JSI_KIND_OBJECT    = 5,
    OP_JSI_KIND_FUNCTION  = 6,
    OP_JSI_KIND_SYMBOL    = 7,
    OP_JSI_KIND_BIGINT    = 8
};

/* ============================================================================
 * Host JS VM Imports (provided by JS `createWasmJsiHostImports` in V8 / JSC)
 * ============================================================================ */

OP_JSI_IMPORT("global")
int32_t op_jsi_global(void);

OP_JSI_IMPORT("release_handle")
void op_jsi_release_handle(int32_t handle);

OP_JSI_IMPORT("make_undefined")
int32_t op_jsi_make_undefined(void);

OP_JSI_IMPORT("make_null")
int32_t op_jsi_make_null(void);

OP_JSI_IMPORT("make_bool")
int32_t op_jsi_make_bool(int32_t value);

OP_JSI_IMPORT("make_number")
int32_t op_jsi_make_number(double value);

OP_JSI_IMPORT("make_string")
int32_t op_jsi_make_string(const char *utf8, int32_t len);

OP_JSI_IMPORT("make_object")
int32_t op_jsi_make_object(void);

OP_JSI_IMPORT("make_array")
int32_t op_jsi_make_array(int32_t length);

OP_JSI_IMPORT("value_kind")
int32_t op_jsi_value_kind(int32_t handle);

OP_JSI_IMPORT("get_bool")
int32_t op_jsi_get_bool(int32_t handle);

OP_JSI_IMPORT("get_number")
double op_jsi_get_number(int32_t handle);

OP_JSI_IMPORT("get_string_len")
int32_t op_jsi_get_string_len(int32_t handle);

OP_JSI_IMPORT("get_string_utf8")
int32_t op_jsi_get_string_utf8(int32_t handle, char *buf, int32_t cap);

OP_JSI_IMPORT("get_property")
int32_t op_jsi_get_property(int32_t obj_handle, const char *name, int32_t name_len);

OP_JSI_IMPORT("set_property")
void op_jsi_set_property(int32_t obj_handle, const char *name, int32_t name_len, int32_t val_handle);

OP_JSI_IMPORT("has_property")
int32_t op_jsi_has_property(int32_t obj_handle, const char *name, int32_t name_len);

OP_JSI_IMPORT("call")
int32_t op_jsi_call(int32_t fn_handle, int32_t this_handle, const int32_t *arg_handles, int32_t argc);

OP_JSI_IMPORT("create_host_function")
int32_t op_jsi_create_host_function(int32_t host_fn_id, const char *name, int32_t name_len, int32_t param_count);

OP_JSI_IMPORT("create_host_object")
int32_t op_jsi_create_host_object(int32_t host_obj_id);

OP_JSI_IMPORT("eval_utf8")
int32_t op_jsi_eval_utf8(const char *code, int32_t len, const char *source_url, int32_t url_len);

/* ============================================================================
 * Wasm Exports (called by host JS VM to initialize and dispatch JSI callbacks)
 * ============================================================================ */

OP_JSI_EXPORT("op_jsi_init")
int32_t op_jsi_init(void);

OP_JSI_EXPORT("op_jsi_alloc")
void *op_jsi_alloc(int32_t size);

OP_JSI_EXPORT("op_jsi_free")
void op_jsi_free(void *ptr);

OP_JSI_EXPORT("op_jsi_invoke_host_function")
int32_t op_jsi_invoke_host_function(int32_t host_fn_id, int32_t this_handle, const int32_t *arg_handles, int32_t argc);

OP_JSI_EXPORT("op_jsi_host_object_get")
int32_t op_jsi_host_object_get(int32_t host_obj_id, const char *name, int32_t name_len);

OP_JSI_EXPORT("op_jsi_host_object_set")
void op_jsi_host_object_set(int32_t host_obj_id, const char *name, int32_t name_len, int32_t val_handle);

OP_JSI_EXPORT("op_jsi_release_host_object")
void op_jsi_release_host_object(int32_t host_obj_id);

OP_JSI_EXPORT("op_jsi_release_host_function")
void op_jsi_release_host_function(int32_t host_fn_id);

/* Diagnostic / introspection exports for Fabric UIManager state */
OP_JSI_EXPORT("op_jsi_fabric_node_count")
int32_t op_jsi_fabric_node_count(void);

OP_JSI_EXPORT("op_jsi_fabric_root_commits")
int32_t op_jsi_fabric_root_commits(void);

#ifdef __cplusplus
}
#endif

#endif /* OPENPEACH_JSI_HOST_H */
