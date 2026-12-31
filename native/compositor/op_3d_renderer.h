#pragma once

#include "op_compositor.h"
#include <stddef.h>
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

typedef struct op_3d_vertex_s {
  float px, py, pz;
  float nx, ny, nz;
  float u, v;
} op_3d_vertex_t;

enum op_3d_projection_t {
  OP_3D_PROJ_PERSPECTIVE = 0,
  OP_3D_PROJ_ORTHOGRAPHIC = 1,
};

enum op_3d_light_type_t {
  OP_3D_LIGHT_DIRECTIONAL = 0,
  OP_3D_LIGHT_POINT = 1,
};

OP_COMP_API op_3d_renderer_t* op_3d_create(uint32_t width, uint32_t height);
OP_COMP_API void op_3d_destroy(op_3d_renderer_t* renderer);
OP_COMP_API void op_3d_clear_scene(op_3d_renderer_t* renderer);

OP_COMP_API void op_3d_set_camera(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float fov_deg);

OP_COMP_API void op_3d_set_camera_ex(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float up_x, float up_y, float up_z,
    float fov_deg,
    float near_plane,
    float far_plane,
    uint32_t projection_mode,
    float ortho_scale);

OP_COMP_API void op_3d_clear_lights(op_3d_renderer_t* renderer);

OP_COMP_API void op_3d_add_directional_light(
    op_3d_renderer_t* renderer,
    float dir_x, float dir_y, float dir_z,
    float r, float g, float b,
    float intensity);

OP_COMP_API void op_3d_add_point_light(
    op_3d_renderer_t* renderer,
    float pos_x, float pos_y, float pos_z,
    float r, float g, float b,
    float intensity,
    float range);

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

OP_COMP_API uint32_t op_3d_add_mesh(
    op_3d_renderer_t* renderer,
    const op_3d_vertex_t* vertices,
    uint32_t vertex_count,
    const uint32_t* indices,
    uint32_t index_count,
    const float* model_matrix_4x4,
    op_3d_pbr_material_t material,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height);

OP_COMP_API uint32_t op_3d_add_mesh_rgba(
    op_3d_renderer_t* renderer,
    const op_3d_vertex_t* vertices,
    uint32_t vertex_count,
    const uint32_t* indices,
    uint32_t index_count,
    const float* model_matrix_4x4,
    float r, float g, float b, float a, float metallic, float roughness,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height);

OP_COMP_API void op_3d_add_sphere(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    uint32_t segments,
    uint32_t rings,
    op_3d_pbr_material_t material);

OP_COMP_API void op_3d_add_sphere_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    uint32_t segments,
    uint32_t rings,
    float r, float g, float b, float a, float metallic, float roughness);

OP_COMP_API void op_3d_add_plane(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float width,
    float depth,
    float rot_y_rad,
    op_3d_pbr_material_t material);

OP_COMP_API void op_3d_add_plane_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float width,
    float depth,
    float rot_y_rad,
    float r, float g, float b, float a, float metallic, float roughness);

OP_COMP_API void op_3d_add_cylinder(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    float height,
    uint32_t segments,
    op_3d_pbr_material_t material);

OP_COMP_API void op_3d_add_cylinder_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    float height,
    uint32_t segments,
    float r, float g, float b, float a, float metallic, float roughness);

OP_COMP_API uint32_t op_3d_add_obj_mesh(
    op_3d_renderer_t* renderer,
    const char* obj_text,
    size_t obj_len,
    float tx, float ty, float tz,
    float scale,
    float rot_y_rad,
    op_3d_pbr_material_t material,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height);

OP_COMP_API uint32_t op_3d_add_obj_mesh_rgba(
    op_3d_renderer_t* renderer,
    const char* obj_text,
    size_t obj_len,
    float tx, float ty, float tz,
    float scale,
    float rot_y_rad,
    float r, float g, float b, float a, float metallic, float roughness,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height);

OP_COMP_API uint32_t op_3d_get_triangle_count(op_3d_renderer_t* renderer);

OP_COMP_API uint32_t op_3d_render_rgba(
    op_3d_renderer_t* renderer,
    uint8_t* out_rgba,
    uint32_t out_capacity);

#ifdef __cplusplus
}
#endif
