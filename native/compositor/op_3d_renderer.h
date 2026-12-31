#pragma once

#include "op_compositor.h"
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct op_3d_renderer_s op_3d_renderer_t;

typedef struct op_3d_pbr_material_s {
  float base_r, base_g, base_b, base_a;
  float metallic;
  float roughness;
} op_3d_pbr_material_t;

OP_COMP_API op_3d_renderer_t* op_3d_create(uint32_t width, uint32_t height);
OP_COMP_API void op_3d_destroy(op_3d_renderer_t* renderer);
OP_COMP_API void op_3d_clear_scene(op_3d_renderer_t* renderer);
OP_COMP_API void op_3d_set_camera(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float fov_deg);
OP_COMP_API void op_3d_add_cube(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float size,
    float rot_y_rad,
    op_3d_pbr_material_t material);
OP_COMP_API void op_3d_add_cube_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float size,
    float rot_y_rad,
    float r, float g, float b, float metallic, float roughness);
OP_COMP_API uint32_t op_3d_render_rgba(op_3d_renderer_t* renderer, uint8_t* out_rgba, uint32_t out_capacity);

#ifdef __cplusplus
}
#endif
