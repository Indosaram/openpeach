#pragma once

#include "op_compositor.h"
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct op_gles3_context_s op_gles3_context_t;

OP_COMP_API op_gles3_context_t* op_gles3_create_context(uint32_t width, uint32_t height);
OP_COMP_API void op_gles3_destroy_context(op_gles3_context_t* ctx);
OP_COMP_API uint32_t op_gles3_gen_buffer(op_gles3_context_t* ctx);
OP_COMP_API void op_gles3_delete_buffer(op_gles3_context_t* ctx, uint32_t id);
OP_COMP_API uint32_t op_gles3_gen_vertex_array(op_gles3_context_t* ctx);
OP_COMP_API void op_gles3_delete_vertex_array(op_gles3_context_t* ctx, uint32_t id);
OP_COMP_API uint32_t op_gles3_gen_texture_3d(op_gles3_context_t* ctx, uint32_t w, uint32_t h, uint32_t depth);
OP_COMP_API void op_gles3_delete_texture_3d(op_gles3_context_t* ctx, uint32_t id);
OP_COMP_API uint32_t op_gles3_create_program(op_gles3_context_t* ctx, const char* vs_glsl300, const char* fs_glsl300);
OP_COMP_API void op_gles3_delete_program(op_gles3_context_t* ctx, uint32_t id);
OP_COMP_API void op_gles3_use_program(op_gles3_context_t* ctx, uint32_t program_id);
OP_COMP_API void op_gles3_draw_arrays_instanced(op_gles3_context_t* ctx, uint32_t mode, int32_t first, int32_t count, int32_t instance_count);
OP_COMP_API uint64_t op_gles3_fence_sync(op_gles3_context_t* ctx);
OP_COMP_API int32_t op_gles3_client_wait_sync(op_gles3_context_t* ctx, uint64_t sync_id);
OP_COMP_API void op_gles3_delete_sync(op_gles3_context_t* ctx, uint64_t sync_id);
OP_COMP_API uint32_t op_gles3_get_draw_count(op_gles3_context_t* ctx);

#ifdef __cplusplus
}
#endif
