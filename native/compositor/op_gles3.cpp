#include "op_gles3.h"

#include <limits>
#include <string>
#include <unordered_map>
#include <unordered_set>

struct op_gles3_context_s {
  uint32_t width = 1;
  uint32_t height = 1;
  uint32_t next_handle = 1;
  uint64_t next_sync = 1;
  uint32_t active_program = 0;
  uint32_t draw_count = 0;
  std::unordered_set<uint32_t> buffers;
  std::unordered_set<uint32_t> vaos;
  std::unordered_map<uint32_t, uint64_t> textures_3d;
  std::unordered_map<uint32_t, std::pair<std::string, std::string>> programs;
  std::unordered_set<uint64_t> signaled_syncs;

  uint32_t alloc_handle() {
    uint32_t id = next_handle++;
    if (id == 0) id = next_handle++;
    return id;
  }
};

op_gles3_context_t* op_gles3_create_context(uint32_t width, uint32_t height) {
  auto* ctx = new op_gles3_context_t();
  ctx->width = width > 0 ? width : 1;
  ctx->height = height > 0 ? height : 1;
  return ctx;
}

void op_gles3_destroy_context(op_gles3_context_t* ctx) {
  delete ctx;
}

uint32_t op_gles3_gen_buffer(op_gles3_context_t* ctx) {
  if (!ctx) return 0;
  const uint32_t id = ctx->alloc_handle();
  ctx->buffers.insert(id);
  return id;
}

void op_gles3_delete_buffer(op_gles3_context_t* ctx, uint32_t id) {
  if (ctx) ctx->buffers.erase(id);
}

uint32_t op_gles3_gen_vertex_array(op_gles3_context_t* ctx) {
  if (!ctx) return 0;
  const uint32_t id = ctx->alloc_handle();
  ctx->vaos.insert(id);
  return id;
}

void op_gles3_delete_vertex_array(op_gles3_context_t* ctx, uint32_t id) {
  if (ctx) ctx->vaos.erase(id);
}

uint32_t op_gles3_gen_texture_3d(op_gles3_context_t* ctx, uint32_t w, uint32_t h, uint32_t depth) {
  if (!ctx || w == 0 || h == 0 || depth == 0) return 0;
  const uint64_t wh = static_cast<uint64_t>(w) * static_cast<uint64_t>(h);
  if (wh > std::numeric_limits<uint64_t>::max() / static_cast<uint64_t>(depth)) return 0;
  const uint32_t id = ctx->alloc_handle();
  ctx->textures_3d[id] = wh * static_cast<uint64_t>(depth);
  return id;
}

void op_gles3_delete_texture_3d(op_gles3_context_t* ctx, uint32_t id) {
  if (ctx) ctx->textures_3d.erase(id);
}

uint32_t op_gles3_create_program(op_gles3_context_t* ctx, const char* vs_glsl300, const char* fs_glsl300) {
  if (!ctx || !vs_glsl300 || !fs_glsl300) return 0;
  const uint32_t id = ctx->alloc_handle();
  ctx->programs[id] = {std::string(vs_glsl300), std::string(fs_glsl300)};
  return id;
}

void op_gles3_delete_program(op_gles3_context_t* ctx, uint32_t id) {
  if (!ctx) return;
  ctx->programs.erase(id);
  if (ctx->active_program == id) ctx->active_program = 0;
}

void op_gles3_use_program(op_gles3_context_t* ctx, uint32_t program_id) {
  if (!ctx) return;
  if (program_id == 0 || ctx->programs.count(program_id)) {
    ctx->active_program = program_id;
  }
}

void op_gles3_draw_arrays_instanced(
    op_gles3_context_t* ctx,
    uint32_t /*mode*/,
    int32_t first,
    int32_t count,
    int32_t instance_count) {
  if (!ctx || ctx->active_program == 0 || first < 0 || count <= 0 || instance_count <= 0) return;
  ctx->draw_count += static_cast<uint32_t>(instance_count);
}

uint64_t op_gles3_fence_sync(op_gles3_context_t* ctx) {
  if (!ctx) return 0;
  uint64_t id = ctx->next_sync++;
  if (id == 0) id = ctx->next_sync++;
  ctx->signaled_syncs.insert(id);
  return id;
}

int32_t op_gles3_client_wait_sync(op_gles3_context_t* ctx, uint64_t sync_id) {
  if (!ctx) return 0;
  return ctx->signaled_syncs.count(sync_id) ? 1 : 0;
}

void op_gles3_delete_sync(op_gles3_context_t* ctx, uint64_t sync_id) {
  if (ctx) ctx->signaled_syncs.erase(sync_id);
}

uint32_t op_gles3_get_draw_count(op_gles3_context_t* ctx) {
  return ctx ? ctx->draw_count : 0;
}
