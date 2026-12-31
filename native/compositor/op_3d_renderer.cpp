#include "op_3d_renderer.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace {

struct Vec3 {
  float x, y, z;
};

Vec3 operator+(Vec3 a, Vec3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
Vec3 operator-(Vec3 a, Vec3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }

float dot3(Vec3 a, Vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
Vec3 cross3(Vec3 a, Vec3 b) {
  return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}
Vec3 normalize3(Vec3 v) {
  float len = std::sqrt(dot3(v, v));
  return len > 1e-6f ? Vec3{v.x / len, v.y / len, v.z / len} : Vec3{0, 0, 1};
}

struct Triangle {
  Vec3 v0, v1, v2;
  Vec3 normal;
  op_3d_pbr_material_t mat;
};

}  // namespace

struct op_3d_renderer_s {
  uint32_t width = 1;
  uint32_t height = 1;
  Vec3 eye{0.0f, 1.5f, 4.0f};
  Vec3 target{0.0f, 0.0f, 0.0f};
  float fov_deg = 55.0f;
  std::vector<Triangle> tris;
};

op_3d_renderer_t* op_3d_create(uint32_t width, uint32_t height) {
  auto* r = new op_3d_renderer_t();
  r->width = std::max<uint32_t>(1, width);
  r->height = std::max<uint32_t>(1, height);
  return r;
}

void op_3d_destroy(op_3d_renderer_t* renderer) {
  delete renderer;
}

void op_3d_clear_scene(op_3d_renderer_t* renderer) {
  if (renderer) renderer->tris.clear();
}

void op_3d_set_camera(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float fov_deg) {
  if (!renderer) return;
  renderer->eye = {eye_x, eye_y, eye_z};
  renderer->target = {target_x, target_y, target_z};
  renderer->fov_deg = std::clamp(fov_deg, 15.0f, 120.0f);
}

void op_3d_add_cube(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float size,
    float rot_y_rad,
    op_3d_pbr_material_t material) {
  if (!renderer) return;
  const float h = size * 0.5f;
  const float c = std::cos(rot_y_rad);
  const float s = std::sin(rot_y_rad);

  auto xform = [&](float x, float y, float z) -> Vec3 {
    return {cx + x * c + z * s, cy + y, cz - x * s + z * c};
  };

  Vec3 p[8] = {
      xform(-h, -h,  h), xform( h, -h,  h), xform( h,  h,  h), xform(-h,  h,  h),
      xform(-h, -h, -h), xform( h, -h, -h), xform( h,  h, -h), xform(-h,  h, -h),
  };

  const int faces[12][3] = {
      {0, 1, 2}, {0, 2, 3},  // front
      {1, 5, 6}, {1, 6, 2},  // right
      {5, 4, 7}, {5, 7, 6},  // back
      {4, 0, 3}, {4, 3, 7},  // left
      {3, 2, 6}, {3, 6, 7},  // top
      {4, 5, 1}, {4, 1, 0},  // bottom
  };

  for (const auto& f : faces) {
    Vec3 a = p[f[0]], b = p[f[1]], d = p[f[2]];
    Vec3 n = normalize3(cross3(b - a, d - a));
    renderer->tris.push_back({a, b, d, n, material});
  }
}

void op_3d_add_cube_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float size,
    float rot_y_rad,
    float r, float g, float b, float metallic, float roughness) {
  op_3d_add_cube(renderer, cx, cy, cz, size, rot_y_rad, {r, g, b, 1.0f, metallic, roughness});
}

uint32_t op_3d_render_rgba(op_3d_renderer_t* renderer, uint8_t* out_rgba, uint32_t out_capacity) {
  if (!renderer || !out_rgba) return 0;
  const uint32_t w = renderer->width;
  const uint32_t h = renderer->height;
  if (w == 0 || h == 0 || w > 16384u || h > 16384u) return 0;
  const uint64_t pixels = static_cast<uint64_t>(w) * static_cast<uint64_t>(h);
  const uint64_t needed = pixels * 4ULL;
  if (needed == 0 || needed > static_cast<uint64_t>(out_capacity)) return 0;

  // Clear background to studio dark slate
  for (size_t i = 0; i < static_cast<size_t>(pixels); ++i) {
    out_rgba[i * 4 + 0] = 16;
    out_rgba[i * 4 + 1] = 18;
    out_rgba[i * 4 + 2] = 24;
    out_rgba[i * 4 + 3] = 255;
  }

  std::vector<float> zbuf(static_cast<size_t>(pixels), std::numeric_limits<float>::infinity());
  const Vec3 fwd = normalize3(renderer->target - renderer->eye);
  const Vec3 right = normalize3(cross3(fwd, Vec3{0.0f, 1.0f, 0.0f}));
  const Vec3 up = cross3(right, fwd);
  const float aspect = static_cast<float>(w) / static_cast<float>(h);
  const float tan_half = std::tan((renderer->fov_deg * 3.14159265f / 180.0f) * 0.5f);
  const Vec3 light_dir = normalize3(Vec3{0.6f, 0.9f, 0.8f});

  auto project = [&](Vec3 p, float& sx, float& sy, float& sz) -> bool {
    Vec3 rel = p - renderer->eye;
    float cz = dot3(rel, fwd);
    if (cz <= 0.1f) return false;
    float cx = dot3(rel, right);
    float cy = dot3(rel, up);
    float ndc_x = cx / (cz * tan_half * aspect);
    float ndc_y = cy / (cz * tan_half);
    sx = (ndc_x * 0.5f + 0.5f) * static_cast<float>(w);
    sy = (0.5f - ndc_y * 0.5f) * static_cast<float>(h);
    sz = cz;
    return std::isfinite(sx) && std::isfinite(sy) && std::isfinite(sz);
  };

  uint32_t shaded_pixels = 0;
  const float max_wf = static_cast<float>(w - 1);
  const float max_hf = static_cast<float>(h - 1);
  for (const auto& t : renderer->tris) {
    float x0, y0, z0, x1, y1, z1, x2, y2, z2;
    if (!project(t.v0, x0, y0, z0) || !project(t.v1, x1, y1, z1) || !project(t.v2, x2, y2, z2)) {
      continue;
    }
    const float area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (std::abs(area) < 1e-4f) continue;

    // Simple PBR-inspired diffuse + Blinn-Phong specular term
    const float ndotl = std::max(0.0f, dot3(t.normal, light_dir));
    const Vec3 half_vec = normalize3(light_dir + normalize3(renderer->eye - t.v0));
    const float shininess = std::max(4.0f, (1.0f - std::clamp(t.mat.roughness, 0.05f, 1.0f)) * 96.0f);
    const float spec = std::pow(std::max(0.0f, dot3(t.normal, half_vec)), shininess) *
                       (0.25f + 0.75f * std::clamp(t.mat.metallic, 0.0f, 1.0f));
    const float ambient = 0.22f;
    const uint8_t cr = static_cast<uint8_t>(std::clamp((t.mat.base_r * (ambient + ndotl * 0.85f) + spec) * 255.0f, 0.0f, 255.0f));
    const uint8_t cg = static_cast<uint8_t>(std::clamp((t.mat.base_g * (ambient + ndotl * 0.85f) + spec) * 255.0f, 0.0f, 255.0f));
    const uint8_t cb = static_cast<uint8_t>(std::clamp((t.mat.base_b * (ambient + ndotl * 0.85f) + spec) * 255.0f, 0.0f, 255.0f));
    const uint8_t ca = static_cast<uint8_t>(std::clamp(t.mat.base_a * 255.0f, 0.0f, 255.0f));

    const float fmin_x = std::clamp(std::floor(std::min({x0, x1, x2})), 0.0f, max_wf);
    const float fmax_x = std::clamp(std::ceil(std::max({x0, x1, x2})), 0.0f, max_wf);
    const float fmin_y = std::clamp(std::floor(std::min({y0, y1, y2})), 0.0f, max_hf);
    const float fmax_y = std::clamp(std::ceil(std::max({y0, y1, y2})), 0.0f, max_hf);
    const int min_x = static_cast<int>(fmin_x);
    const int max_x = static_cast<int>(fmax_x);
    const int min_y = static_cast<int>(fmin_y);
    const int max_y = static_cast<int>(fmax_y);

    for (int py = min_y; py <= max_y; ++py) {
      for (int px = min_x; px <= max_x; ++px) {
        const float fx = static_cast<float>(px) + 0.5f;
        const float fy = static_cast<float>(py) + 0.5f;
        const float w0 = ((x1 - fx) * (y2 - fy) - (y1 - fy) * (x2 - fx)) / area;
        const float w1 = ((x2 - fx) * (y0 - fy) - (y2 - fy) * (x0 - fx)) / area;
        const float w2 = 1.0f - w0 - w1;
        if (w0 >= 0.0f && w1 >= 0.0f && w2 >= 0.0f) {
          const float depth = w0 * z0 + w1 * z1 + w2 * z2;
          const size_t idx = static_cast<size_t>(py) * static_cast<size_t>(w) + static_cast<size_t>(px);
          if (depth < zbuf[idx]) {
            zbuf[idx] = depth;
            out_rgba[idx * 4 + 0] = cr;
            out_rgba[idx * 4 + 1] = cg;
            out_rgba[idx * 4 + 2] = cb;
            out_rgba[idx * 4 + 3] = ca;
            shaded_pixels += 1;
          }
        }
      }
    }
  }
  return shaded_pixels;
}
