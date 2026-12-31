#include "op_3d_renderer.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

namespace {

constexpr float kPi = 3.14159265358979323846f;

struct Vec3 {
  float x, y, z;
};

struct Vec2 {
  float u, v;
};

Vec3 operator+(Vec3 a, Vec3 b) { return {a.x + b.x, a.y + b.y, a.z + b.z}; }
Vec3 operator-(Vec3 a, Vec3 b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
Vec3 operator*(Vec3 a, float s) { return {a.x * s, a.y * s, a.z * s}; }
Vec3 operator*(Vec3 a, Vec3 b) { return {a.x * b.x, a.y * b.y, a.z * b.z}; }

float dot3(Vec3 a, Vec3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
Vec3 cross3(Vec3 a, Vec3 b) {
  return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}
float length3(Vec3 v) { return std::sqrt(dot3(v, v)); }
Vec3 normalize3(Vec3 v) {
  const float len = length3(v);
  return len > 1e-6f ? Vec3{v.x / len, v.y / len, v.z / len} : Vec3{0.0f, 0.0f, 1.0f};
}
Vec3 lerp3(Vec3 a, Vec3 b, float t) { return a + (b - a) * t; }
bool isFiniteVec3(Vec3 v) {
  return std::isfinite(v.x) && std::isfinite(v.y) && std::isfinite(v.z);
}
float clampFinite01(float v) {
  return std::isfinite(v) ? std::clamp(v, 0.0f, 1.0f) : 0.0f;
}

struct Texture2D {
  uint32_t width = 0;
  uint32_t height = 0;
  bool has_translucency = false;
  std::vector<uint8_t> rgba;

  void sample(float u, float v, float& out_r, float& out_g, float& out_b, float& out_a) const {
    if (width == 0 || height == 0 || rgba.empty() || !std::isfinite(u) || !std::isfinite(v)) {
      out_r = out_g = out_b = out_a = 1.0f;
      return;
    }
    const float raw_wu = u - std::floor(u);
    const float raw_wv = v - std::floor(v);
    if (!std::isfinite(raw_wu) || !std::isfinite(raw_wv)) {
      out_r = out_g = out_b = out_a = 1.0f;
      return;
    }
    const float wu = std::clamp(raw_wu, 0.0f, 1.0f);
    const float wv = std::clamp(raw_wv, 0.0f, 1.0f);
    const float fx = wu * static_cast<float>(width) - 0.5f;
    const float fy = wv * static_cast<float>(height) - 0.5f;
    const int x0 = static_cast<int>(std::floor(fx));
    const int y0 = static_cast<int>(std::floor(fy));
    const float tx = std::clamp(fx - static_cast<float>(x0), 0.0f, 1.0f);
    const float ty = std::clamp(fy - static_cast<float>(y0), 0.0f, 1.0f);

    auto wrap = [](int c, uint32_t dim) -> uint32_t {
      const int m = static_cast<int>(dim);
      int r = c % m;
      if (r < 0) r += m;
      return static_cast<uint32_t>(r);
    };
    const uint32_t ix0 = wrap(x0, width);
    const uint32_t ix1 = wrap(x0 + 1, width);
    const uint32_t iy0 = wrap(y0, height);
    const uint32_t iy1 = wrap(y0 + 1, height);

    auto fetch = [&](uint32_t x, uint32_t y) -> std::array<float, 4> {
      const size_t idx = (static_cast<size_t>(y) * static_cast<size_t>(width) + static_cast<size_t>(x)) * 4u;
      return {
          static_cast<float>(rgba[idx + 0]) * (1.0f / 255.0f),
          static_cast<float>(rgba[idx + 1]) * (1.0f / 255.0f),
          static_cast<float>(rgba[idx + 2]) * (1.0f / 255.0f),
          static_cast<float>(rgba[idx + 3]) * (1.0f / 255.0f),
      };
    };

    const auto c00 = fetch(ix0, iy0);
    const auto c10 = fetch(ix1, iy0);
    const auto c01 = fetch(ix0, iy1);
    const auto c11 = fetch(ix1, iy1);

    const float w00 = (1.0f - tx) * (1.0f - ty);
    const float w10 = tx * (1.0f - ty);
    const float w01 = (1.0f - tx) * ty;
    const float w11 = tx * ty;

    out_r = c00[0] * w00 + c10[0] * w10 + c01[0] * w01 + c11[0] * w11;
    out_g = c00[1] * w00 + c10[1] * w10 + c01[1] * w01 + c11[1] * w11;
    out_b = c00[2] * w00 + c10[2] * w10 + c01[2] * w01 + c11[2] * w11;
    out_a = c00[3] * w00 + c10[3] * w10 + c01[3] * w01 + c11[3] * w11;
  }
};

struct Light {
  uint32_t type = OP_3D_LIGHT_DIRECTIONAL;
  Vec3 vec{0.6f, 0.9f, 0.8f};  // direction (directional) or position (point)
  Vec3 color{1.0f, 1.0f, 1.0f};
  float intensity = 1.0f;
  float range = 10.0f;
};

struct Triangle {
  Vec3 p0, p1, p2;
  Vec3 n0, n1, n2;
  Vec2 uv0, uv1, uv2;
  op_3d_pbr_material_t mat;
  int32_t texture_id = -1;
};

struct ClipVertex {
  Vec3 view_pos;
  Vec3 world_pos;
  Vec3 normal;
  Vec2 uv;
};

ClipVertex lerpClipVertex(const ClipVertex& a, const ClipVertex& b, float t) {
  return {
      lerp3(a.view_pos, b.view_pos, t),
      lerp3(a.world_pos, b.world_pos, t),
      normalize3(lerp3(a.normal, b.normal, t)),
      {a.uv.u + (b.uv.u - a.uv.u) * t, a.uv.v + (b.uv.v - a.uv.v) * t},
  };
}

Vec3 transformPoint4x4(const float* m, Vec3 p) {
  if (!m) return p;
  // Column-major 4x4 matrix
  const float x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12];
  const float y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13];
  const float z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14];
  const float w = m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15];
  if (std::fabs(w) > 1e-6f && std::fabs(w - 1.0f) > 1e-6f) {
    return {x / w, y / w, z / w};
  }
  return {x, y, z};
}

Vec3 transformNormal4x4(const float* m, Vec3 n) {
  if (!m) return n;
  const float x = m[0] * n.x + m[4] * n.y + m[8] * n.z;
  const float y = m[1] * n.x + m[5] * n.y + m[9] * n.z;
  const float z = m[2] * n.x + m[6] * n.y + m[10] * n.z;
  return normalize3({x, y, z});
}

}  // namespace

struct op_3d_renderer_s {
  uint32_t width = 1;
  uint32_t height = 1;
  Vec3 eye{0.0f, 1.5f, 4.0f};
  Vec3 target{0.0f, 0.0f, 0.0f};
  Vec3 up{0.0f, 1.0f, 0.0f};
  float fov_deg = 55.0f;
  float near_plane = 0.05f;
  float far_plane = 200.0f;
  uint32_t projection = OP_3D_PROJ_PERSPECTIVE;
  float ortho_scale = 2.0f;
  std::vector<Light> lights;
  std::vector<Texture2D> textures;
  std::vector<Triangle> tris;

  int32_t addTexture(const uint8_t* rgba, uint32_t tw, uint32_t th) {
    if (!rgba || tw == 0 || th == 0 || tw > 4096u || th > 4096u) return -1;
    const size_t total = static_cast<size_t>(tw) * static_cast<size_t>(th) * 4u;
    Texture2D tex;
    tex.width = tw;
    tex.height = th;
    tex.rgba.assign(rgba, rgba + total);
    for (size_t i = 3; i < total; i += 4) {
      if (tex.rgba[i] < 255) {
        tex.has_translucency = true;
        break;
      }
    }
    const int32_t id = static_cast<int32_t>(textures.size());
    textures.push_back(std::move(tex));
    return id;
  }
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
  if (!renderer) return;
  renderer->tris.clear();
  renderer->textures.clear();
}

void op_3d_set_camera(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float fov_deg) {
  if (!renderer) return;
  renderer->eye = {eye_x, eye_y, eye_z};
  renderer->target = {target_x, target_y, target_z};
  renderer->up = {0.0f, 1.0f, 0.0f};
  renderer->fov_deg = std::clamp(fov_deg, 10.0f, 150.0f);
  renderer->projection = OP_3D_PROJ_PERSPECTIVE;
}

void op_3d_set_camera_ex(
    op_3d_renderer_t* renderer,
    float eye_x, float eye_y, float eye_z,
    float target_x, float target_y, float target_z,
    float up_x, float up_y, float up_z,
    float fov_deg,
    float near_plane,
    float far_plane,
    uint32_t projection_mode,
    float ortho_scale) {
  if (!renderer) return;
  renderer->eye = {eye_x, eye_y, eye_z};
  renderer->target = {target_x, target_y, target_z};
  Vec3 up_v{up_x, up_y, up_z};
  renderer->up = length3(up_v) > 1e-5f ? normalize3(up_v) : Vec3{0.0f, 1.0f, 0.0f};
  renderer->fov_deg = std::clamp(fov_deg, 10.0f, 150.0f);
  renderer->near_plane = std::max(0.005f, near_plane);
  renderer->far_plane = std::max(renderer->near_plane + 0.1f, far_plane);
  renderer->projection =
      projection_mode == OP_3D_PROJ_ORTHOGRAPHIC ? OP_3D_PROJ_ORTHOGRAPHIC : OP_3D_PROJ_PERSPECTIVE;
  renderer->ortho_scale = std::max(0.05f, ortho_scale);
}

void op_3d_clear_lights(op_3d_renderer_t* renderer) {
  if (renderer) renderer->lights.clear();
}

void op_3d_add_directional_light(
    op_3d_renderer_t* renderer,
    float dir_x, float dir_y, float dir_z,
    float r, float g, float b,
    float intensity) {
  if (!renderer) return;
  Light l;
  l.type = OP_3D_LIGHT_DIRECTIONAL;
  l.vec = normalize3({dir_x, dir_y, dir_z});
  l.color = {std::max(0.0f, r), std::max(0.0f, g), std::max(0.0f, b)};
  l.intensity = std::max(0.0f, intensity);
  renderer->lights.push_back(l);
}

void op_3d_add_point_light(
    op_3d_renderer_t* renderer,
    float pos_x, float pos_y, float pos_z,
    float r, float g, float b,
    float intensity,
    float range) {
  if (!renderer) return;
  Light l;
  l.type = OP_3D_LIGHT_POINT;
  l.vec = {pos_x, pos_y, pos_z};
  l.color = {std::max(0.0f, r), std::max(0.0f, g), std::max(0.0f, b)};
  l.intensity = std::max(0.0f, intensity);
  l.range = std::max(0.1f, range);
  renderer->lights.push_back(l);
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

  const int quads[6][4] = {
      {0, 1, 2, 3},  // front
      {1, 5, 6, 2},  // right
      {5, 4, 7, 6},  // back
      {4, 0, 3, 7},  // left
      {3, 2, 6, 7},  // top
      {4, 5, 1, 0},  // bottom
  };

  for (const auto& q : quads) {
    const Vec3 a = p[q[0]], b = p[q[1]], d = p[q[2]], e = p[q[3]];
    const Vec3 n = normalize3(cross3(b - a, d - a));
    renderer->tris.push_back({a, b, d, n, n, n, {0.0f, 1.0f}, {1.0f, 1.0f}, {1.0f, 0.0f}, material, -1});
    renderer->tris.push_back({a, d, e, n, n, n, {0.0f, 1.0f}, {1.0f, 0.0f}, {0.0f, 0.0f}, material, -1});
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

uint32_t op_3d_add_mesh(
    op_3d_renderer_t* renderer,
    const op_3d_vertex_t* vertices,
    uint32_t vertex_count,
    const uint32_t* indices,
    uint32_t index_count,
    const float* model_matrix_4x4,
    op_3d_pbr_material_t material,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height) {
  if (!renderer || !vertices || vertex_count < 3) return 0;
  const int32_t tex_id = renderer->addTexture(texture_rgba, tex_width, tex_height);
  uint32_t added = 0;

  auto emit_tri = [&](uint32_t i0, uint32_t i1, uint32_t i2) {
    if (i0 >= vertex_count || i1 >= vertex_count || i2 >= vertex_count) return;
    const auto& v0 = vertices[i0];
    const auto& v1 = vertices[i1];
    const auto& v2 = vertices[i2];
    const Vec3 p0 = transformPoint4x4(model_matrix_4x4, {v0.px, v0.py, v0.pz});
    const Vec3 p1 = transformPoint4x4(model_matrix_4x4, {v1.px, v1.py, v1.pz});
    const Vec3 p2 = transformPoint4x4(model_matrix_4x4, {v2.px, v2.py, v2.pz});
    const Vec3 flat_n = normalize3(cross3(p1 - p0, p2 - p0));

    auto resolve_n = [&](const op_3d_vertex_t& v) -> Vec3 {
      const Vec3 raw{v.nx, v.ny, v.nz};
      if (length3(raw) < 1e-5f) return flat_n;
      return transformNormal4x4(model_matrix_4x4, raw);
    };

    renderer->tris.push_back({
        p0, p1, p2,
        resolve_n(v0), resolve_n(v1), resolve_n(v2),
        {v0.u, v0.v}, {v1.u, v1.v}, {v2.u, v2.v},
        material,
        tex_id,
    });
    added += 1;
  };

  constexpr uint64_t kMaxMeshElements = 16ULL * 1024ULL * 1024ULL;
  if (indices && index_count >= 3) {
    const uint64_t limit = std::min<uint64_t>(static_cast<uint64_t>(index_count), kMaxMeshElements);
    for (uint64_t i = 0; i + 2 < limit; i += 3) {
      emit_tri(indices[i], indices[i + 1], indices[i + 2]);
    }
  } else {
    const uint64_t limit = std::min<uint64_t>(static_cast<uint64_t>(vertex_count), kMaxMeshElements);
    for (uint64_t i = 0; i + 2 < limit; i += 3) {
      emit_tri(static_cast<uint32_t>(i), static_cast<uint32_t>(i + 1), static_cast<uint32_t>(i + 2));
    }
  }
  return added;
}

void op_3d_add_sphere(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    uint32_t segments,
    uint32_t rings,
    op_3d_pbr_material_t material) {
  if (!renderer || radius <= 0.0f) return;
  const uint32_t segs = std::clamp(segments, 4u, 96u);
  const uint32_t rgs = std::clamp(rings, 3u, 64u);

  std::vector<op_3d_vertex_t> verts;
  std::vector<uint32_t> inds;
  verts.reserve(static_cast<size_t>(rgs + 1) * static_cast<size_t>(segs + 1));

  for (uint32_t y = 0; y <= rgs; ++y) {
    const float v = static_cast<float>(y) / static_cast<float>(rgs);
    const float phi = v * kPi;
    const float sp = std::sin(phi);
    const float cp = std::cos(phi);
    for (uint32_t x = 0; x <= segs; ++x) {
      const float u = static_cast<float>(x) / static_cast<float>(segs);
      const float theta = u * 2.0f * kPi;
      const float nx = sp * std::cos(theta);
      const float ny = cp;
      const float nz = sp * std::sin(theta);
      verts.push_back({
          cx + nx * radius,
          cy + ny * radius,
          cz + nz * radius,
          nx, ny, nz,
          u, v,
      });
    }
  }

  for (uint32_t y = 0; y < rgs; ++y) {
    for (uint32_t x = 0; x < segs; ++x) {
      const uint32_t i0 = y * (segs + 1) + x;
      const uint32_t i1 = i0 + 1;
      const uint32_t i2 = i0 + (segs + 1);
      const uint32_t i3 = i2 + 1;
      inds.push_back(i0); inds.push_back(i2); inds.push_back(i1);
      inds.push_back(i1); inds.push_back(i2); inds.push_back(i3);
    }
  }

  op_3d_add_mesh(
      renderer,
      verts.data(),
      static_cast<uint32_t>(verts.size()),
      inds.data(),
      static_cast<uint32_t>(inds.size()),
      nullptr,
      material,
      nullptr,
      0,
      0);
}

void op_3d_add_plane(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float width,
    float depth,
    float rot_y_rad,
    op_3d_pbr_material_t material) {
  if (!renderer || width <= 0.0f || depth <= 0.0f) return;
  const float hw = width * 0.5f;
  const float hd = depth * 0.5f;
  const float c = std::cos(rot_y_rad);
  const float s = std::sin(rot_y_rad);
  auto xf = [&](float x, float z) -> Vec3 {
    return {cx + x * c + z * s, cy, cz - x * s + z * c};
  };
  const Vec3 p0 = xf(-hw, hd);
  const Vec3 p1 = xf(hw, hd);
  const Vec3 p2 = xf(hw, -hd);
  const Vec3 p3 = xf(-hw, -hd);
  const op_3d_vertex_t verts[4] = {
      {p0.x, p0.y, p0.z, 0.0f, 1.0f, 0.0f, 0.0f, 1.0f},
      {p1.x, p1.y, p1.z, 0.0f, 1.0f, 0.0f, 1.0f, 1.0f},
      {p2.x, p2.y, p2.z, 0.0f, 1.0f, 0.0f, 1.0f, 0.0f},
      {p3.x, p3.y, p3.z, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f},
  };
  const uint32_t inds[6] = {0, 1, 2, 0, 2, 3};
  op_3d_add_mesh(renderer, verts, 4, inds, 6, nullptr, material, nullptr, 0, 0);
}

void op_3d_add_cylinder(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    float height,
    uint32_t segments,
    op_3d_pbr_material_t material) {
  if (!renderer || radius <= 0.0f || height <= 0.0f) return;
  const uint32_t segs = std::clamp(segments, 4u, 96u);
  const float hh = height * 0.5f;
  std::vector<op_3d_vertex_t> verts;
  std::vector<uint32_t> inds;

  // Side wall
  for (uint32_t i = 0; i <= segs; ++i) {
    const float u = static_cast<float>(i) / static_cast<float>(segs);
    const float theta = u * 2.0f * kPi;
    const float nx = std::cos(theta);
    const float nz = std::sin(theta);
    verts.push_back({cx + nx * radius, cy - hh, cz + nz * radius, nx, 0.0f, nz, u, 1.0f});
    verts.push_back({cx + nx * radius, cy + hh, cz + nz * radius, nx, 0.0f, nz, u, 0.0f});
  }
  for (uint32_t i = 0; i < segs; ++i) {
    const uint32_t b = i * 2;
    inds.push_back(b); inds.push_back(b + 2); inds.push_back(b + 1);
    inds.push_back(b + 1); inds.push_back(b + 2); inds.push_back(b + 3);
  }

  // Top & bottom caps
  const uint32_t top_center = static_cast<uint32_t>(verts.size());
  verts.push_back({cx, cy + hh, cz, 0.0f, 1.0f, 0.0f, 0.5f, 0.5f});
  const uint32_t bot_center = static_cast<uint32_t>(verts.size());
  verts.push_back({cx, cy - hh, cz, 0.0f, -1.0f, 0.0f, 0.5f, 0.5f});
  const uint32_t ring_base = static_cast<uint32_t>(verts.size());
  for (uint32_t i = 0; i <= segs; ++i) {
    const float theta = (static_cast<float>(i) / static_cast<float>(segs)) * 2.0f * kPi;
    const float ct = std::cos(theta);
    const float st = std::sin(theta);
    verts.push_back({cx + ct * radius, cy + hh, cz + st * radius, 0.0f, 1.0f, 0.0f, ct * 0.5f + 0.5f, st * 0.5f + 0.5f});
    verts.push_back({cx + ct * radius, cy - hh, cz + st * radius, 0.0f, -1.0f, 0.0f, ct * 0.5f + 0.5f, st * 0.5f + 0.5f});
  }
  for (uint32_t i = 0; i < segs; ++i) {
    const uint32_t t0 = ring_base + i * 2;
    const uint32_t t1 = ring_base + (i + 1) * 2;
    inds.push_back(top_center); inds.push_back(t1); inds.push_back(t0);
    inds.push_back(bot_center); inds.push_back(t0 + 1); inds.push_back(t1 + 1);
  }

  op_3d_add_mesh(
      renderer,
      verts.data(),
      static_cast<uint32_t>(verts.size()),
      inds.data(),
      static_cast<uint32_t>(inds.size()),
      nullptr,
      material,
      nullptr,
      0,
      0);
}

uint32_t op_3d_add_obj_mesh(
    op_3d_renderer_t* renderer,
    const char* obj_text,
    size_t obj_len,
    float tx, float ty, float tz,
    float scale,
    float rot_y_rad,
    op_3d_pbr_material_t material,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height) {
  if (!renderer || !obj_text || obj_len == 0) return 0;

  std::vector<Vec3> positions;
  std::vector<Vec3> normals;
  std::vector<Vec2> uvs;
  std::vector<op_3d_vertex_t> verts;
  std::vector<uint32_t> inds;

  const float c = std::cos(rot_y_rad);
  const float s = std::sin(rot_y_rad);
  const float sc = (std::isfinite(scale) && scale > 0.0f) ? scale : 1.0f;

  auto resolve_idx = [](int raw, size_t count) -> int {
    if (raw > 0) return raw - 1;
    if (raw < 0) return static_cast<int>(count) + raw;
    return -1;
  };

  std::istringstream iss(std::string(obj_text, obj_len));
  std::string line;
  while (std::getline(iss, line)) {
    if (line.empty() || line[0] == '#') continue;
    std::istringstream ls(line);
    std::string tag;
    ls >> tag;
    if (tag == "v") {
      float x = 0.0f, y = 0.0f, z = 0.0f;
      if (ls >> x >> y >> z) {
        const float sx = x * sc;
        const float sy = y * sc;
        const float sz = z * sc;
        positions.push_back({tx + sx * c + sz * s, ty + sy, tz - sx * s + sz * c});
      }
    } else if (tag == "vn") {
      float nx = 0.0f, ny = 0.0f, nz = 1.0f;
      if (ls >> nx >> ny >> nz) {
        normals.push_back(normalize3({nx * c + nz * s, ny, -nx * s + nz * c}));
      }
    } else if (tag == "vt") {
      float u = 0.0f, v = 0.0f;
      if (ls >> u >> v) {
        uvs.push_back({u, 1.0f - v});
      }
    } else if (tag == "f") {
      std::vector<uint32_t> face_verts;
      std::string tok;
      while (ls >> tok) {
        int vi = 0, ti = 0, ni = 0;
        const size_t s1 = tok.find('/');
        if (s1 == std::string::npos) {
          vi = std::atoi(tok.c_str());
        } else {
          vi = std::atoi(tok.substr(0, s1).c_str());
          const size_t s2 = tok.find('/', s1 + 1);
          if (s2 == std::string::npos) {
            ti = std::atoi(tok.substr(s1 + 1).c_str());
          } else {
            if (s2 > s1 + 1) ti = std::atoi(tok.substr(s1 + 1, s2 - s1 - 1).c_str());
            if (s2 + 1 < tok.size()) ni = std::atoi(tok.substr(s2 + 1).c_str());
          }
        }
        const int pi = resolve_idx(vi, positions.size());
        if (pi < 0 || static_cast<size_t>(pi) >= positions.size()) continue;
        const int uvi = resolve_idx(ti, uvs.size());
        const int nri = resolve_idx(ni, normals.size());
        const Vec3 p = positions[static_cast<size_t>(pi)];
        const Vec3 n = (nri >= 0 && static_cast<size_t>(nri) < normals.size())
                           ? normals[static_cast<size_t>(nri)]
                           : Vec3{0.0f, 0.0f, 0.0f};
        const Vec2 uv = (uvi >= 0 && static_cast<size_t>(uvi) < uvs.size())
                            ? uvs[static_cast<size_t>(uvi)]
                            : Vec2{0.0f, 0.0f};
        face_verts.push_back(static_cast<uint32_t>(verts.size()));
        verts.push_back({p.x, p.y, p.z, n.x, n.y, n.z, uv.u, uv.v});
      }
      // Fan triangulation for triangles, quads, and convex n-gons
      for (size_t k = 1; k + 1 < face_verts.size(); ++k) {
        inds.push_back(face_verts[0]);
        inds.push_back(face_verts[k]);
        inds.push_back(face_verts[k + 1]);
      }
    }
  }

  if (verts.size() < 3 || inds.size() < 3) return 0;
  return op_3d_add_mesh(
      renderer,
      verts.data(),
      static_cast<uint32_t>(verts.size()),
      inds.data(),
      static_cast<uint32_t>(inds.size()),
      nullptr,
      material,
      texture_rgba,
      tex_width,
      tex_height);
}

uint32_t op_3d_add_mesh_rgba(
    op_3d_renderer_t* renderer,
    const op_3d_vertex_t* vertices,
    uint32_t vertex_count,
    const uint32_t* indices,
    uint32_t index_count,
    const float* model_matrix_4x4,
    float r, float g, float b, float a, float metallic, float roughness,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height) {
  return op_3d_add_mesh(
      renderer, vertices, vertex_count, indices, index_count, model_matrix_4x4,
      {r, g, b, a, metallic, roughness}, texture_rgba, tex_width, tex_height);
}

void op_3d_add_sphere_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    uint32_t segments,
    uint32_t rings,
    float r, float g, float b, float a, float metallic, float roughness) {
  op_3d_add_sphere(renderer, cx, cy, cz, radius, segments, rings, {r, g, b, a, metallic, roughness});
}

void op_3d_add_plane_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float width,
    float depth,
    float rot_y_rad,
    float r, float g, float b, float a, float metallic, float roughness) {
  op_3d_add_plane(renderer, cx, cy, cz, width, depth, rot_y_rad, {r, g, b, a, metallic, roughness});
}

void op_3d_add_cylinder_rgba(
    op_3d_renderer_t* renderer,
    float cx, float cy, float cz,
    float radius,
    float height,
    uint32_t segments,
    float r, float g, float b, float a, float metallic, float roughness) {
  op_3d_add_cylinder(renderer, cx, cy, cz, radius, height, segments, {r, g, b, a, metallic, roughness});
}

uint32_t op_3d_add_obj_mesh_rgba(
    op_3d_renderer_t* renderer,
    const char* obj_text,
    size_t obj_len,
    float tx, float ty, float tz,
    float scale,
    float rot_y_rad,
    float r, float g, float b, float a, float metallic, float roughness,
    const uint8_t* texture_rgba,
    uint32_t tex_width,
    uint32_t tex_height) {
  return op_3d_add_obj_mesh(
      renderer, obj_text, obj_len, tx, ty, tz, scale, rot_y_rad,
      {r, g, b, a, metallic, roughness}, texture_rgba, tex_width, tex_height);
}

uint32_t op_3d_get_triangle_count(op_3d_renderer_t* renderer) {
  return renderer ? static_cast<uint32_t>(renderer->tris.size()) : 0u;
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

  if (renderer->tris.empty() || !isFiniteVec3(renderer->eye) || !isFiniteVec3(renderer->target)) {
    return 0;
  }

  std::vector<float> zbuf(static_cast<size_t>(pixels), std::numeric_limits<float>::infinity());
  const Vec3 fwd = normalize3(renderer->target - renderer->eye);
  Vec3 up_hint = renderer->up;
  if (std::fabs(dot3(fwd, up_hint)) > 0.999f) {
    up_hint = {0.0f, 0.0f, 1.0f};
  }
  const Vec3 right = normalize3(cross3(fwd, up_hint));
  const Vec3 cam_up = cross3(right, fwd);
  const float aspect = static_cast<float>(w) / static_cast<float>(h);
  const float tan_half = std::tan((renderer->fov_deg * kPi / 180.0f) * 0.5f);
  const bool is_ortho = renderer->projection == OP_3D_PROJ_ORTHOGRAPHIC;
  const float near_z = renderer->near_plane;
  const float far_z = renderer->far_plane;

  // Default studio key light when caller has not configured explicit lights
  std::vector<Light> active_lights = renderer->lights;
  if (active_lights.empty()) {
    active_lights.push_back(Light{
        OP_3D_LIGHT_DIRECTIONAL,
        normalize3({0.6f, 0.9f, 0.8f}),
        {1.0f, 1.0f, 1.0f},
        1.0f,
        10.0f,
    });
  }

  auto to_view = [&](Vec3 p) -> Vec3 {
    const Vec3 rel = p - renderer->eye;
    return {dot3(rel, right), dot3(rel, cam_up), dot3(rel, fwd)};
  };

  auto project_view = [&](Vec3 vp, float& sx, float& sy, float& sz, float& inv_z) -> bool {
    if (vp.z < near_z || vp.z > far_z) return false;
    float ndc_x = 0.0f;
    float ndc_y = 0.0f;
    if (is_ortho) {
      ndc_x = vp.x / (renderer->ortho_scale * aspect);
      ndc_y = vp.y / renderer->ortho_scale;
      inv_z = 1.0f;
    } else {
      ndc_x = vp.x / (vp.z * tan_half * aspect);
      ndc_y = vp.y / (vp.z * tan_half);
      inv_z = 1.0f / vp.z;
    }
    sx = (ndc_x * 0.5f + 0.5f) * static_cast<float>(w);
    sy = (0.5f - ndc_y * 0.5f) * static_cast<float>(h);
    sz = vp.z;
    return std::isfinite(sx) && std::isfinite(sy) && std::isfinite(sz);
  };

  // Partition opaque vs translucent triangles; sort translucent back-to-front
  std::vector<size_t> opaque_indices;
  std::vector<std::pair<float, size_t>> translucent_indices;
  opaque_indices.reserve(renderer->tris.size());

  for (size_t i = 0; i < renderer->tris.size(); ++i) {
    const auto& t = renderer->tris[i];
    if (!isFiniteVec3(t.p0) || !isFiniteVec3(t.p1) || !isFiniteVec3(t.p2)) {
      continue;
    }
    const bool tex_alpha = (t.texture_id >= 0 &&
                            static_cast<size_t>(t.texture_id) < renderer->textures.size() &&
                            renderer->textures[static_cast<size_t>(t.texture_id)].has_translucency);
    if ((std::isfinite(t.mat.base_a) && t.mat.base_a < 0.999f) || tex_alpha) {
      const Vec3 c = (t.p0 + t.p1 + t.p2) * (1.0f / 3.0f);
      const float cz = dot3(c - renderer->eye, fwd);
      if (!std::isfinite(cz)) continue;
      translucent_indices.push_back({cz, i});
    } else {
      opaque_indices.push_back(i);
    }
  }
  std::sort(translucent_indices.begin(), translucent_indices.end(),
            [](const auto& a, const auto& b) { return a.first > b.first; });

  uint32_t shaded_pixels = 0;
  const float max_wf = static_cast<float>(w - 1);
  const float max_hf = static_cast<float>(h - 1);

  auto rasterize_clipped = [&](const ClipVertex& a,
                               const ClipVertex& b,
                               const ClipVertex& c,
                               const op_3d_pbr_material_t& mat,
                               int32_t tex_id,
                               bool blend_alpha) {
    float x0, y0, z0, iz0, x1, y1, z1, iz1, x2, y2, z2, iz2;
    if (!project_view(a.view_pos, x0, y0, z0, iz0) ||
        !project_view(b.view_pos, x1, y1, z1, iz1) ||
        !project_view(c.view_pos, x2, y2, z2, iz2)) {
      return;
    }

    const float area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (!std::isfinite(area) || std::fabs(area) < 1e-4f) return;

    const float fmin_x = std::clamp(std::floor(std::min({x0, x1, x2})), 0.0f, max_wf);
    const float fmax_x = std::clamp(std::ceil(std::max({x0, x1, x2})), 0.0f, max_wf);
    const float fmin_y = std::clamp(std::floor(std::min({y0, y1, y2})), 0.0f, max_hf);
    const float fmax_y = std::clamp(std::ceil(std::max({y0, y1, y2})), 0.0f, max_hf);
    const int min_x = static_cast<int>(fmin_x);
    const int max_x = static_cast<int>(fmax_x);
    const int min_y = static_cast<int>(fmin_y);
    const int max_y = static_cast<int>(fmax_y);

    const float inv_area = 1.0f / area;
    if (!std::isfinite(inv_area)) return;
    const float metallic = clampFinite01(mat.metallic);
    const float roughness = std::isfinite(mat.roughness) ? std::clamp(mat.roughness, 0.04f, 1.0f) : 0.5f;
    const float shininess = std::max(4.0f, (1.0f - roughness) * (1.0f - roughness) * 144.0f + 4.0f);
    const Texture2D* tex =
        (tex_id >= 0 && static_cast<size_t>(tex_id) < renderer->textures.size())
            ? &renderer->textures[static_cast<size_t>(tex_id)]
            : nullptr;

    for (int py = min_y; py <= max_y; ++py) {
      for (int px = min_x; px <= max_x; ++px) {
        const float fx = static_cast<float>(px) + 0.5f;
        const float fy = static_cast<float>(py) + 0.5f;
        const float w0 = ((x1 - fx) * (y2 - fy) - (y1 - fy) * (x2 - fx)) * inv_area;
        const float w1 = ((x2 - fx) * (y0 - fy) - (y2 - fy) * (x0 - fx)) * inv_area;
        const float w2 = 1.0f - w0 - w1;
        if (!std::isfinite(w0) || !std::isfinite(w1) || !std::isfinite(w2) ||
            w0 < 0.0f || w1 < 0.0f || w2 < 0.0f) continue;

        float depth = 0.0f;
        float b0 = w0, b1 = w1, b2 = w2;
        if (is_ortho) {
          depth = w0 * z0 + w1 * z1 + w2 * z2;
        } else {
          const float interp_iz = w0 * iz0 + w1 * iz1 + w2 * iz2;
          if (!std::isfinite(interp_iz) || !(interp_iz > 1e-8f)) continue;
          depth = 1.0f / interp_iz;
          b0 = (w0 * iz0) * depth;
          b1 = (w1 * iz1) * depth;
          b2 = (w2 * iz2) * depth;
        }
        if (!std::isfinite(depth) || depth < near_z || depth > far_z) continue;

        const size_t idx = static_cast<size_t>(py) * static_cast<size_t>(w) + static_cast<size_t>(px);
        if (depth >= zbuf[idx]) continue;

        const Vec3 wp = a.world_pos * b0 + b.world_pos * b1 + c.world_pos * b2;
        Vec3 n = normalize3(a.normal * b0 + b.normal * b1 + c.normal * b2);
        const Vec3 view_dir = is_ortho ? (fwd * -1.0f) : normalize3(renderer->eye - wp);
        if (dot3(n, view_dir) < 0.0f) {
          n = n * -1.0f;
        }

        float tr = 1.0f, tg = 1.0f, tb = 1.0f, ta = 1.0f;
        if (tex) {
          const float u = a.uv.u * b0 + b.uv.u * b1 + c.uv.u * b2;
          const float v = a.uv.v * b0 + b.uv.v * b1 + c.uv.v * b2;
          tex->sample(u, v, tr, tg, tb, ta);
        }

        const Vec3 albedo{
            clampFinite01(mat.base_r * tr),
            clampFinite01(mat.base_g * tg),
            clampFinite01(mat.base_b * tb),
        };
        const float alpha = clampFinite01(mat.base_a * ta);
        if (alpha <= 1e-4f) continue;

        // Schlick Fresnel base reflectance F0
        const Vec3 f0{
            0.04f * (1.0f - metallic) + albedo.x * metallic,
            0.04f * (1.0f - metallic) + albedo.y * metallic,
            0.04f * (1.0f - metallic) + albedo.z * metallic,
        };

        Vec3 lit = albedo * 0.22f;
        for (const auto& l : active_lights) {
          Vec3 ldir{0.0f, 1.0f, 0.0f};
          float atten = l.intensity;
          if (l.type == OP_3D_LIGHT_POINT) {
            const Vec3 to_l = l.vec - wp;
            const float dist = length3(to_l);
            ldir = dist > 1e-5f ? (to_l * (1.0f / dist)) : Vec3{0.0f, 1.0f, 0.0f};
            const float ratio = dist / std::max(0.1f, l.range);
            atten = l.intensity / (1.0f + ratio * ratio);
          } else {
            ldir = l.vec;
          }

          const float ndotl = std::max(0.0f, dot3(n, ldir));
          if (ndotl <= 0.0f) continue;

          const Vec3 hvec = normalize3(ldir + view_dir);
          const float ndoth = std::max(0.0f, dot3(n, hvec));
          const float vdoth = std::clamp(dot3(view_dir, hvec), 0.0f, 1.0f);
          const float fres_pow = std::pow(1.0f - vdoth, 5.0f);
          const Vec3 fresnel{
              f0.x + (1.0f - f0.x) * fres_pow,
              f0.y + (1.0f - f0.y) * fres_pow,
              f0.z + (1.0f - f0.z) * fres_pow,
          };

          const Vec3 kd{
              (1.0f - fresnel.x) * (1.0f - metallic),
              (1.0f - fresnel.y) * (1.0f - metallic),
              (1.0f - fresnel.z) * (1.0f - metallic),
          };
          const Vec3 diff = (kd * albedo) * (ndotl * 0.88f);
          const float spec_term =
              std::pow(ndoth, shininess) * (0.25f + 0.75f * (1.0f - roughness)) * ndotl;
          const Vec3 spec = fresnel * spec_term;

          lit = lit + (diff + spec) * l.color * atten;
        }

        const float sr = clampFinite01(lit.x);
        const float sg = clampFinite01(lit.y);
        const float sb = clampFinite01(lit.z);

        if (blend_alpha && alpha < 0.999f) {
          const float inv_a = 1.0f - alpha;
          const float dr = static_cast<float>(out_rgba[idx * 4 + 0]) * (1.0f / 255.0f);
          const float dg = static_cast<float>(out_rgba[idx * 4 + 1]) * (1.0f / 255.0f);
          const float db = static_cast<float>(out_rgba[idx * 4 + 2]) * (1.0f / 255.0f);
          out_rgba[idx * 4 + 0] = static_cast<uint8_t>(clampFinite01(sr * alpha + dr * inv_a) * 255.0f);
          out_rgba[idx * 4 + 1] = static_cast<uint8_t>(clampFinite01(sg * alpha + dg * inv_a) * 255.0f);
          out_rgba[idx * 4 + 2] = static_cast<uint8_t>(clampFinite01(sb * alpha + db * inv_a) * 255.0f);
          out_rgba[idx * 4 + 3] = 255;
        } else {
          zbuf[idx] = depth;
          out_rgba[idx * 4 + 0] = static_cast<uint8_t>(sr * 255.0f);
          out_rgba[idx * 4 + 1] = static_cast<uint8_t>(sg * 255.0f);
          out_rgba[idx * 4 + 2] = static_cast<uint8_t>(sb * 255.0f);
          out_rgba[idx * 4 + 3] = 255;
        }
        shaded_pixels += 1;
      }
    }
  };

  auto submit_triangle = [&](const Triangle& t, bool blend_alpha) {
    ClipVertex poly[3] = {
        {to_view(t.p0), t.p0, t.n0, t.uv0},
        {to_view(t.p1), t.p1, t.n1, t.uv1},
        {to_view(t.p2), t.p2, t.n2, t.uv2},
    };
    // Clip against z >= near_z
    ClipVertex clipped[4];
    int count = 0;
    for (int i = 0; i < 3; ++i) {
      const ClipVertex& cur = poly[i];
      const ClipVertex& nxt = poly[(i + 1) % 3];
      const bool cur_in = cur.view_pos.z >= near_z;
      const bool nxt_in = nxt.view_pos.z >= near_z;
      if (cur_in) {
        clipped[count++] = cur;
      }
      if (cur_in != nxt_in) {
        const float denom = nxt.view_pos.z - cur.view_pos.z;
        const float frac = std::fabs(denom) > 1e-6f ? (near_z - cur.view_pos.z) / denom : 0.0f;
        clipped[count++] = lerpClipVertex(cur, nxt, std::clamp(frac, 0.0f, 1.0f));
      }
    }
    if (count == 3) {
      rasterize_clipped(clipped[0], clipped[1], clipped[2], t.mat, t.texture_id, blend_alpha);
    } else if (count == 4) {
      rasterize_clipped(clipped[0], clipped[1], clipped[2], t.mat, t.texture_id, blend_alpha);
      rasterize_clipped(clipped[0], clipped[2], clipped[3], t.mat, t.texture_id, blend_alpha);
    }
  };

  // Pass 1: Opaque geometry with depth write
  for (size_t idx : opaque_indices) {
    submit_triangle(renderer->tris[idx], false);
  }
  // Pass 2: Back-to-front alpha-blended translucent geometry
  for (const auto& entry : translucent_indices) {
    submit_triangle(renderer->tris[entry.second], true);
  }

  return shaded_pixels;
}
