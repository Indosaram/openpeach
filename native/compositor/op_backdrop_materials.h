#pragma once

// How Apple's materials and glass change what is behind them. This is packages/core/src/backdrop-materials.ts in C++: that file
// has the sources of the numbers and the meaning of each field, and packages/core/test/backdrop-materials.test.ts keeps the
// tables and the programs of the two equal.

#include "include/core/SkBitmap.h"
#include "include/core/SkBlendMode.h"
#include "include/core/SkBlender.h"
#include "include/core/SkBlurTypes.h"
#include "include/core/SkCanvas.h"
#include "include/core/SkColorFilter.h"
#include "include/core/SkData.h"
#include "include/core/SkImage.h"
#include "include/core/SkImageFilter.h"
#include "include/core/SkMaskFilter.h"
#include "include/core/SkMatrix.h"
#include "include/core/SkPaint.h"
#include "include/core/SkPath.h"
#include "include/core/SkPathBuilder.h"
#include "include/core/SkPixmap.h"
#include "include/core/SkRRect.h"
#include "include/core/SkShader.h"
#include "include/core/SkString.h"
#include "include/core/SkSurface.h"
#include "include/effects/SkImageFilters.h"
#include "include/effects/SkRuntimeEffect.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <optional>
#include <vector>

namespace openpeach {

using Tone = std::array<float, 17>;

struct GlassRim {
  std::array<float, 3> light;  // on black, three fifths white and white, 0..255
  float white;
  float shade;
  float shadow;
  std::array<float, 2> contact;
};

struct BackdropMaterial {
  Tone tone{};  // 0..255
  float chroma = 0.0f;
  std::array<float, 2> sharp{};
  bool in_bounds = false;
  const GlassRim* rim = nullptr;
  bool tinted = false;
  std::array<float, 3> base{};
  std::array<float, 3> by_luma{};
};

namespace backdrop_detail {

inline constexpr float kSmallGlass = 60.0f;
inline constexpr float kLargeGlass = 118.0f;

inline constexpr GlassRim kLightRim{{57, 40, 10}, 0.34f, 0.32f, 0.11f, {0.9f, 0.59f}};
inline constexpr GlassRim kSheetRim{{57, 40, 10}, 0.0f, 0.32f, 0.11f, {0.9f, 0.59f}};
inline constexpr GlassRim kDarkRim{{62, 39, 24}, 0.34f, 0.0f, 0.17f, {0.6f, 0}};
inline constexpr GlassRim kClearRim{{85, 153, 0}, 1.0f, 0.0f, 0.0f, {0.6f, 0}};
inline constexpr GlassRim kLightTintRim{{98, 98, 0}, 0.14f, 0.32f, 0.11f, {0.9f, 0.59f}};
inline constexpr GlassRim kDarkTintRim{{82, 82, 0}, 0.14f, 0.0f, 0.17f, {0.6f, 0}};

struct LargeGlass {
  Tone tone;
  std::array<float, 2> sharp;
};

struct Row {
  std::array<float, 2> match;  // level 0..255 and alpha of the tint
  bool specular;
  bool in_bounds;
  const GlassRim* rim;
  float chroma;
  std::array<float, 2> sharp;
  const LargeGlass* large;
  Tone tone;
};

inline constexpr Tone kSmallLightGlass{133, 141, 149, 157, 164, 172, 180, 188, 195, 202, 210, 217, 225, 232, 239, 246, 253};
inline constexpr LargeGlass kLargeDarkGlass{
    {32, 45, 58, 70, 82, 92, 102, 109, 116, 121, 125, 127, 129, 129, 128, 125, 122},
    {0, 0.22f}};
inline constexpr LargeGlass kLargeLightGlass{
    {135, 144, 152, 161, 169, 178, 186, 194, 202, 209, 216, 223, 230, 237, 243, 249, 254},
    {0.34f, 0.08f}};

inline constexpr Row kRows[] = {
    // light ultraThin
    {{235, 0.38f}, false, true, nullptr, 0.55f, {0, 0}, nullptr,
     {88, 99, 109, 120, 130, 140, 150, 160, 170, 180, 190, 199, 209, 218, 227, 236, 245}},
    // light thin
    {{243, 0.61f}, false, true, nullptr, 0.54f, {0, 0}, nullptr,
     {142, 151, 159, 167, 175, 182, 189, 195, 201, 206, 212, 218, 223, 228, 234, 239, 245}},
    // light regular
    {{248, 0.79f}, false, true, nullptr, 0.37f, {0, 0}, nullptr,
     {197, 199, 201, 204, 208, 212, 216, 220, 224, 228, 231, 235, 238, 241, 243, 244, 245}},
    // light thick, ultraThick
    {{247, 0.94f}, false, true, nullptr, 0.18f, {0, 0}, nullptr,
     {233, 234, 234, 235, 236, 238, 239, 241, 242, 243, 244, 245, 246, 246, 246, 246, 245}},
    // light bar
    {{255, 0.8f}, false, true, nullptr, 0.27f, {0, 0}, nullptr,
     {178, 186, 194, 202, 210, 218, 226, 233, 239, 245, 249, 253, 255, 255, 254, 251, 247}},
    // dark ultraThin
    {{66, 0.43f}, false, true, nullptr, 0.55f, {0, 0}, nullptr,
     {31, 39, 47, 55, 64, 73, 82, 91, 100, 109, 118, 128, 137, 147, 157, 167, 177}},
    // dark thin
    {{48, 0.64f}, false, true, nullptr, 0.54f, {0, 0}, nullptr,
     {31, 37, 43, 49, 55, 60, 65, 70, 76, 81, 86, 92, 98, 104, 110, 117, 125}},
    // dark regular
    {{47, 0.82f}, false, true, nullptr, 0.38f, {0, 0}, nullptr,
     {31, 38, 44, 49, 53, 56, 59, 62, 64, 66, 68, 69, 71, 74, 76, 79, 83}},
    // dark thick, ultraThick
    {{37, 0.98f}, false, true, nullptr, 0.18f, {0, 0}, nullptr,
     {31, 34, 36, 38, 39, 40, 41, 42, 42, 42, 42, 41, 41, 40, 39, 38, 37}},
    // dark bar
    {{49, 0.78f}, false, true, nullptr, 0.5f, {0, 0}, nullptr,
     {18, 31, 42, 51, 59, 64, 69, 72, 74, 76, 77, 78, 79, 80, 81, 84, 87}},
    // The selected tab, on what the glass of the tab bar shows. Read over black, grey and white screens in both modes; the
    // chroma is that of the dark tab bar in the capture 14-weather-composite.
    {{0, 0.07f}, false, true, nullptr, 1.1f, {0, 0}, nullptr,
     {0, 0, 0, 1, 19, 37, 55, 73, 91, 109, 128, 146, 164, 182, 200, 218, 237}},
    {{0, 0.26f}, false, true, nullptr, 1.1f, {0, 0}, nullptr,
     {0, 0, 10, 24, 38, 52, 66, 80, 94, 108, 122, 136, 150, 164, 178, 192, 206}},
    // light glass
    {{254, 0.53f}, true, false, &kLightRim, 0.95f, {0.56f, 0.06f}, &kLargeLightGlass,
     kSmallLightGlass},
    // A sheet of half height in light mode, which stays as light as small glass. In dark mode it is within 4 of large glass.
    {{255, 0.52f}, true, false, &kSheetRim, 0.95f, {0.56f, 0.06f}, nullptr,
     kSmallLightGlass},
    // dark glass
    {{119, 0.4f}, true, false, &kDarkRim, 1.13f, {0.1f, 0.46f}, &kLargeDarkGlass,
     {32, 47, 62, 76, 89, 102, 113, 124, 134, 143, 151, 159, 166, 172, 177, 181, 185}},
    // clear glass
    {{255, 0.2f}, true, false, &kClearRim, 1.06f, {0, 0}, nullptr,
     {32, 47, 62, 78, 93, 108, 124, 139, 154, 168, 184, 199, 214, 230, 245, 255, 255}},
};

// Secondary text over a surface: SECONDARY_TEXT in backdrop-materials.ts, as light and dark.
enum class TextSurface { kNone, kGlass, kThin, kMaterial };
inline constexpr float kSecondaryText[2][3][3] = {
    {{1, 0, -102}, {1.11f, -0.555f, 11.4f}, {2, -1.485f, 8.5f}},
    {{1, 0, 77}, {1.005f, -0.577f, 136}, {1.5f, -1.113f, 142}},
};

inline constexpr char kSecondaryTextBlender[] = R"(
uniform float3 law;
uniform float alpha;
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  if (dst.a <= 0) return src;
  float3 ground = float3(dst.rgb / dst.a);
  float3 text = clamp(law.x * ground + law.y * dot(ground, float3(0.2126, 0.7152, 0.0722)) + law.z, 0, 1);
  return half4(half3(mix(ground, text, min(float(src.a) / alpha, 1)) * dst.a), dst.a);
})";

struct TintedGlass {
  float alpha, a, b, c, d;
  const GlassRim* rim;
  std::array<float, 2> sharp;
};
inline constexpr TintedGlass kTinted[] = {
    {0.9f, 0.932f, 0.053f, 0.088f, -0.091f, &kLightTintRim, {0.56f, 0.06f}},
    {0.95f, 0.991f, -0.167f, 0.152f, 0.005f, &kDarkTintRim, {0.1f, 0.46f}},
};

inline constexpr char kBoundsShader[] = R"(
uniform float2 size;
half4 main(float2 at) {
  return half4(at.x >= 0 && at.y >= 0 && at.x <= size.x && at.y <= size.y ? 1 : 0);
})";

inline constexpr char kMaterialBlender[] = R"(
uniform float tone[17];
uniform float chroma;
uniform float2 sharp;
uniform float3 base;
uniform float3 byLuma;
float3 shown(float3 ground) {
  float luma = dot(ground, float3(0.2126, 0.7152, 0.0722));
  float value = tone[0];
  for (int i = 0; i < 16; i++) {
    value += (tone[i + 1] - tone[i]) * clamp(luma * 16 - float(i), 0, 1);
  }
  return clamp(value + chroma * (ground - luma) + base + byLuma * luma, 0, 1);
}
half4 main(half4 src, half4 dst) {
  if (src.a <= 0) return dst;
  float3 blurred = shown(float3(src.rgb / src.a));
  float3 step = dst.a > 0 ? shown(float3(dst.rgb / dst.a)) - blurred : float3(0);
  return half4(half3(blurred + max(step, 0) * sharp.x + min(step, 0) * sharp.y), 1);
})";

inline constexpr int kRimPoints = 18;
inline constexpr char kRimShader[] = R"(
uniform float2 size;
uniform float shade;
uniform float2 square;
uniform float2 corner[18];
half4 main(float2 at) {
  float2 inset = size * 0.5 - abs(at - size * 0.5);
  float inside = 1e6;
  float2 facing = float2(0, 1);
  float cut = at.y < size.y * 0.5 ? square.x : square.y;
  if (cut > 0) {
    inside = min(inset.x, inset.y);
    facing = inset.x < inset.y ? float2(1, 0) : float2(0, 1);
  } else for (int i = 0; i < 17; i++) {
    float2 edge = corner[i + 1] - corner[i];
    float2 from = inset - corner[i];
    float2 away = from - edge * clamp(dot(from, edge) / dot(edge, edge), 0, 1);
    float distance = length(away);
    if (distance < abs(inside)) {
      inside = from.y * edge.x - from.x * edge.y < 0 ? -distance : distance;
      facing = abs(normalize(float2(-edge.y, edge.x)));
    }
  }
  // The contact line is darkest a sixth of a point outside, and the light ends where it begins. Both fade over a pixel.
  float covered = clamp(inside * 3 + 0.5, 0, 1);
  float dark = min(1 - covered, clamp(1.25 + inside * 1.5, 0, 1)) * mix(shade, 1, facing.x);
  float depth = max(inside, 0);
  float light = 0.82 * max(0, 1 - depth / 1.15) + 0.33 * exp(-0.468 * depth);
  // Measured around a corner: half of the light is left a few degrees from the straight edge, an eighth on the side.
  light *= 0.13 + 0.4 * sqrt(facing.y) + 0.47 * max(0, 1 - facing.x / 0.052);
  // The top of a sheet, whose corners are cut by the view around it, has about half the light in the outermost third.
  light *= 1 - 0.45 * cut * clamp(1.5 - depth * 3, 0, 1);
  return half4(light * covered, dark, 0, 1);
})";

inline constexpr char kRimBlender[] = R"(
uniform float3 light;
uniform float white;
uniform float2 contact;
uniform float tinted;
half4 main(half4 src, half4 dst) {
  if (dst.a <= 0) return dst;
  float3 glass = float3(dst.rgb / dst.a);
  float luma = dot(glass, float3(0.2126, 0.7152, 0.0722));
  float whole = max(mix(luma, max(max(glass.r, glass.g), glass.b), tinted), 0.001);
  float3 level = mix(float3(luma), glass, white);
  float3 strength = mix(float3(light.x), float3(light.y), min(level / 0.6, 1));
  strength = mix(strength, float3(light.z), max((level - 0.6) / 0.4, 0));
  float3 lit = glass + float(src.r) * strength * mix(glass / whole, float3(1), white);
  float shade = float(src.g) * (contact.x - contact.y * luma);
  lit = lit * (1 - shade) + (glass - luma) * shade * 0.5;
  return half4(half3(clamp(lit, 0, 1)) * dst.a, dst.a);
})";

struct Effects {
  sk_sp<SkRuntimeEffect> bounds, blender, rim, rim_blender;
};

// The compiled programs, or null where one does not compile.
inline const Effects* effects() {
  static const Effects compiled{
      SkRuntimeEffect::MakeForShader(SkString(kBoundsShader)).effect,
      SkRuntimeEffect::MakeForBlender(SkString(kMaterialBlender)).effect,
      SkRuntimeEffect::MakeForShader(SkString(kRimShader)).effect,
      SkRuntimeEffect::MakeForBlender(SkString(kRimBlender)).effect,
  };
  return compiled.bounds && compiled.blender && compiled.rim && compiled.rim_blender ? &compiled : nullptr;
}

inline sk_sp<SkData> uniforms(const std::vector<float>& values) {
  return SkData::MakeWithCopy(values.data(), values.size() * sizeof(float));
}

// The cubics of a continuous corner of radius 1, by the distances to the corner along the incoming and the outgoing side:
// continuousRoundedRectCommands in packages/core/src/skia-renderer.ts, which has the source.
struct ContinuousCorner {
  std::array<SkPoint, 10> points;
};

inline ContinuousCorner continuousCorner(float in_side, float out_side) {
  static constexpr float kEdge = 1.528665f;
  const auto lead = [](float side) {
    const float edge = std::min(kEdge, side / 2.0f);
    const float t = (edge - 1.0f) / (kEdge - 1.0f);
    return std::array<float, 3>{edge, 0.96f + t * (1.08849f - 0.96f), 0.82f + t * (0.868407f - 0.82f)};
  };
  const auto in = lead(in_side);
  const auto out = lead(out_side);
  return {{{{in[0], 0}, {in[1], 0}, {in[2], 0}, {0.631494f, 0.0749114f}, {0.372824f, 0.16906f},
            {0.16906f, 0.372824f}, {0.0749114f, 0.631494f}, {0, out[2]}, {0, out[1]}, {0, out[0]}}}};
}

// The outline of a corner as kRimShader takes it: insets from the corner of the bounds, from the vertical to the
// horizontal side.
inline void appendCorner(std::vector<float>& values, float w, float h, float radius, bool continuous) {
  const float far_away = std::max(w, h) + 2.0f;
  constexpr int kSteps = kRimPoints - 3;
  values.insert(values.end(), {0.0f, far_away});
  if (continuous) {
    const auto corner = continuousCorner(h / radius, w / radius).points;
    const auto add = [&](SkPoint p) { values.insert(values.end(), {p.y() * radius, p.x() * radius}); };
    add(corner[0]);
    for (int curve = 0; curve < 9; curve += 3) {
      for (int i = 3; i <= kSteps; i += 3) {
        const float t = static_cast<float>(i) / kSteps;
        const float s = 1.0f - t;
        add(corner[curve] * (s * s * s) + corner[curve + 1] * (3 * t * s * s) +
            corner[curve + 2] * (3 * t * t * s) + corner[curve + 3] * (t * t * t));
      }
    }
  } else {
    constexpr float kPi = 3.14159265358979323846f;
    for (int i = 0; i <= kSteps; ++i) {
      const float angle = static_cast<float>(i) / kSteps * kPi / 2.0f;
      values.insert(values.end(), {radius * (1.0f - std::cos(angle)), radius * (1.0f - std::sin(angle))});
    }
  }
  values.insert(values.end(), {far_away, 0.0f});
}

}  // namespace backdrop_detail

// The measured material a tint (0..1 each) stands for, or nothing for any other tint.
inline std::optional<BackdropMaterial> backdropMaterialFor(
    const std::array<double, 4>& tint, bool specular, float width, float height) {
  using namespace backdrop_detail;
  const auto same = [&](float alpha) { return std::fabs(tint[3] - alpha) < 0.004; };
  const auto [low, high] = std::minmax({tint[0], tint[1], tint[2]});
  if (specular && high - low > 0.15) {
    for (const TintedGlass& law : kTinted) {
      if (!same(law.alpha)) continue;
      BackdropMaterial material;
      material.sharp = law.sharp;
      material.rim = law.rim;
      material.tinted = true;
      for (size_t i = 0; i < 3; ++i) {
        const float channel = static_cast<float>(tint[i]);
        material.base[i] = channel * law.a + law.d;
        material.by_luma[i] = channel * law.b + law.c;
      }
      return material;
    }
    return std::nullopt;
  }
  for (const Row& row : kRows) {
    if (row.specular != specular || !same(row.match[1])) continue;
    if (std::any_of(tint.begin(), tint.begin() + 3,
                    [&](double channel) { return std::fabs(channel * 255.0 - row.match[0]) >= 0.6; })) {
      continue;
    }
    BackdropMaterial material;
    material.tone = row.tone;
    material.chroma = row.chroma;
    material.sharp = row.sharp;
    material.in_bounds = row.in_bounds;
    material.rim = row.rim;
    if (row.large) {
      const float share =
          std::clamp((std::min(width, height) - kSmallGlass) / (kLargeGlass - kSmallGlass), 0.0f, 1.0f);
      for (size_t i = 0; i < material.tone.size(); ++i) {
        material.tone[i] += (row.large->tone[i] - material.tone[i]) * share;
      }
      for (size_t i = 0; i < 2; ++i) material.sharp[i] += (row.large->sharp[i] - material.sharp[i]) * share;
    }
    return material;
  }
  return std::nullopt;
}

// A rectangle whose masked corners (CACornerMask bits) are continuous.
inline SkPath continuousRoundedRect(const SkRect& rect, float radius, uint32_t masked_corners) {
  const float r = std::min({radius, rect.width() / 2.0f, rect.height() / 2.0f});
  struct Corner {
    SkPoint at;
    SkVector in, out;  // directions of travel, clockwise
    float in_side, out_side;
    uint32_t bit;
  };
  const Corner corners[] = {
      {{rect.right(), rect.bottom()}, {0, 1}, {-1, 0}, rect.height(), rect.width(), 8},
      {{rect.left(), rect.bottom()}, {-1, 0}, {0, -1}, rect.width(), rect.height(), 4},
      {{rect.left(), rect.top()}, {0, -1}, {1, 0}, rect.height(), rect.width(), 1},
      {{rect.right(), rect.top()}, {1, 0}, {0, 1}, rect.width(), rect.height(), 2},
  };
  SkPathBuilder path;
  path.moveTo(rect.right(), rect.centerY());
  for (const Corner& corner : corners) {
    if ((masked_corners & corner.bit) == 0) {
      path.lineTo(corner.at);
      continue;
    }
    const auto curve = backdrop_detail::continuousCorner(corner.in_side / r, corner.out_side / r).points;
    const auto at = [&](size_t i) {
      return corner.at - corner.in * (curve[i].x() * r) + corner.out * (curve[i].y() * r);
    };
    path.lineTo(at(0));
    for (size_t i = 1; i < 10; i += 3) path.cubicTo(at(i), at(i + 1), at(i + 2));
  }
  path.close();
  return path.detach();
}

using backdrop_detail::TextSurface;

inline TextSurface textSurfaceOf(double alpha, bool is_glass) {
  return is_glass ? TextSurface::kGlass : alpha < 0.7 ? TextSurface::kThin : TextSurface::kMaterial;
}

// The blender for text of a color (0..1 each) over a surface, or null for any color but that of secondary labels.
inline sk_sp<SkBlender> secondaryTextBlender(TextSurface surface, const std::array<double, 4>& color) {
  const auto [low, high] = std::minmax({color[0], color[1], color[2]});
  const bool is_dark = low > 0.85;
  if (surface == TextSurface::kNone || std::fabs(color[3] - 0.6) > 0.01 || (!is_dark && high > 0.3)) return nullptr;
  static const sk_sp<SkRuntimeEffect> program =
      SkRuntimeEffect::MakeForBlender(SkString(backdrop_detail::kSecondaryTextBlender)).effect;
  if (!program) return nullptr;
  const float* law = backdrop_detail::kSecondaryText[is_dark ? 1 : 0][static_cast<int>(surface) - 1];
  return program->makeBlender(
      backdrop_detail::uniforms({law[0], law[1], law[2] / 255.0f, static_cast<float>(color[3])}));
}

struct BackdropShape {
  SkRect rect;
  SkRRect rrect;  // the outline with circular corners
  float radius = 0.0f;
  float sigma = 0.0f;
  bool continuous = false;
  uint32_t masked_corners = 15;
};

inline constexpr float kGlassShadowSigma = 16.0f;
inline constexpr float kGlassShadowOffsetY = 8.0f;

// Opacity of the shadow under glass of this size.
inline float glassShadowOpacity(const GlassRim& rim, float width, float height) {
  constexpr float kNone = 62.0f;
  constexpr float kFull = 156.0f;
  return rim.shadow * std::clamp((std::min(width, height) - kNone) / (kFull - kNone), 0.0f, 1.0f);
}

// Four floats: GCC/Clang vector extension where available, portable fallback for MSVC.
#if (defined(__GNUC__) || defined(__clang__)) && !defined(_MSC_VER)
using Float4 __attribute__((vector_size(16))) = float;

inline Float4 loadFloats(const float* at) {
  Float4 values;
  std::memcpy(&values, at, sizeof(values));
  return values;
}
inline Float4 loadBytes(const uint8_t* at) {
  return Float4{static_cast<float>(at[0]), static_cast<float>(at[1]), static_cast<float>(at[2]), static_cast<float>(at[3])} * (1.0f / 255.0f);
}
inline Float4 clamped(Float4 values) {
  const Float4 zero{}, one = zero + 1.0f;
  values = values > zero ? values : zero;
  return values < one ? values : one;
}
inline Float4 selectPositive(Float4 cond, float pos, float neg) {
  return cond > 0.0f ? Float4{} + pos : Float4{} + neg;
}
#else
struct alignas(16) Float4 {
  float v[4];
  float operator[](int i) const { return v[i]; }
  float& operator[](int i) { return v[i]; }
  Float4& operator+=(const Float4& rhs) {
    for (int i = 0; i < 4; ++i) v[i] += rhs.v[i];
    return *this;
  }
};
inline Float4 operator+(const Float4& a, const Float4& b) {
  return {{a.v[0] + b.v[0], a.v[1] + b.v[1], a.v[2] + b.v[2], a.v[3] + b.v[3]}};
}
inline Float4 operator-(const Float4& a, const Float4& b) {
  return {{a.v[0] - b.v[0], a.v[1] - b.v[1], a.v[2] - b.v[2], a.v[3] - b.v[3]}};
}
inline Float4 operator*(const Float4& a, const Float4& b) {
  return {{a.v[0] * b.v[0], a.v[1] * b.v[1], a.v[2] * b.v[2], a.v[3] * b.v[3]}};
}
inline Float4 operator+(const Float4& a, float s) {
  return {{a.v[0] + s, a.v[1] + s, a.v[2] + s, a.v[3] + s}};
}
inline Float4 operator+(float s, const Float4& a) { return a + s; }
inline Float4 operator-(const Float4& a, float s) {
  return {{a.v[0] - s, a.v[1] - s, a.v[2] - s, a.v[3] - s}};
}
inline Float4 operator-(float s, const Float4& a) {
  return {{s - a.v[0], s - a.v[1], s - a.v[2], s - a.v[3]}};
}
inline Float4 operator*(const Float4& a, float s) {
  return {{a.v[0] * s, a.v[1] * s, a.v[2] * s, a.v[3] * s}};
}
inline Float4 operator*(float s, const Float4& a) { return a * s; }
inline Float4 operator/(const Float4& a, float s) {
  return {{a.v[0] / s, a.v[1] / s, a.v[2] / s, a.v[3] / s}};
}
inline Float4 loadFloats(const float* at) {
  Float4 values{};
  std::memcpy(&values, at, sizeof(values));
  return values;
}
inline Float4 loadBytes(const uint8_t* at) {
  return Float4{{static_cast<float>(at[0]), static_cast<float>(at[1]), static_cast<float>(at[2]), static_cast<float>(at[3])}} * (1.0f / 255.0f);
}
inline Float4 clamped(Float4 values) {
  return {{std::clamp(values.v[0], 0.0f, 1.0f), std::clamp(values.v[1], 0.0f, 1.0f),
           std::clamp(values.v[2], 0.0f, 1.0f), std::clamp(values.v[3], 0.0f, 1.0f)}};
}
inline Float4 selectPositive(Float4 cond, float pos, float neg) {
  return {{cond.v[0] > 0.0f ? pos : neg, cond.v[1] > 0.0f ? pos : neg,
           cond.v[2] > 0.0f ? pos : neg, cond.v[3] > 0.0f ? pos : neg}};
}
#endif
inline void storeOpaque(Float4 color, uint8_t* to) {
  color = color * 255.0f + 0.5f;
  for (int i = 0; i < 3; ++i) to[i] = static_cast<uint8_t>(color[i]);
  to[3] = 255;
}

// The light goes up to 1.15, which an integer channel cannot hold.
inline constexpr float kRimShare = 0.85f;

// kRimBlender over the pixels of `area`, which are opaque: `rim` has `kRimShare` of the light and shade, `light` is for all of it.
inline sk_sp<SkImage> blendRim(
    const SkPixmap& pixels, const SkPixmap& rim, SkIPoint rim_at, SkVector rest, const std::vector<float>& light,
    const SkIRect& area) {
  SkBitmap lit;
  if (!lit.tryAllocPixels(pixels.info().makeWH(area.width(), area.height()))) return nullptr;
  const bool is_bgra = pixels.colorType() == kBGRA_8888_SkColorType;
  const Float4 to_luma = is_bgra ? Float4{0.0722f, 0.7152f, 0.2126f, 0} : Float4{0.2126f, 0.7152f, 0.0722f, 0};
  const float white = light[3];
  constexpr float kPerUnit = 1.0f / (65535.0f * kRimShare);
  const auto blend_pixel = [&](const uint8_t* from, float e0, float e1, uint8_t* to) {
    const Float4 glass = loadBytes(from);
    const Float4 parts = glass * to_luma;
    const float luma = parts[0] + parts[1] + parts[2];
    const float whole = std::max(light[6] > 0 ? std::max({glass[0], glass[1], glass[2]}) : luma, 0.001f);
    const Float4 level = luma + (glass - luma) * white;
    Float4 strength = light[0] + (light[1] - light[0]) * clamped(level / 0.6f);
    strength += (light[2] - strength) * clamped((level - 0.6f) / 0.4f);
    const Float4 hue = glass / whole;
    const Float4 bright = glass + (e0 * kPerUnit) * strength * (hue + (1.0f - hue) * white);
    const float shade = e1 * kPerUnit * (light[4] - light[5] * luma);
    storeOpaque(clamped(bright * (1 - shade) + (glass - luma) * shade * 0.5f), to);
  };
  if (rest.x() == 0.0f && rest.y() == 0.0f) {
    for (int y = area.top(); y < area.bottom(); ++y) {
      const uint8_t* from = static_cast<const uint8_t*>(pixels.addr(area.left(), y));
      const uint16_t* edge = static_cast<const uint16_t*>(rim.addr(area.left() - rim_at.x(), y - rim_at.y()));
      uint8_t* to = static_cast<uint8_t*>(lit.getAddr(0, y - area.top()));
      for (int x = area.left(); x < area.right(); ++x, from += 4, edge += 4, to += 4) {
        if (edge[0] == 0 && edge[1] == 0) {
          std::memcpy(to, from, 4);
          continue;
        }
        blend_pixel(from, static_cast<float>(edge[0]), static_cast<float>(edge[1]), to);
      }
    }
  } else {
    const int rw = rim.width();
    const int rh = rim.height();
    const float wx0 = rest.x(), wx1 = 1.0f - rest.x();
    const float wy0 = rest.y(), wy1 = 1.0f - rest.y();
    const float w00 = wx0 * wy0, w10 = wx1 * wy0, w01 = wx0 * wy1, w11 = wx1 * wy1;
    static constexpr uint16_t kZero[4]{0, 0, 0, 0};
    for (int y = area.top(); y < area.bottom(); ++y) {
      const int ry = y - rim_at.y();
      const uint16_t* row0 = (ry - 1 >= 0 && ry - 1 < rh) ? static_cast<const uint16_t*>(rim.addr(0, ry - 1)) : nullptr;
      const uint16_t* row1 = (ry >= 0 && ry < rh) ? static_cast<const uint16_t*>(rim.addr(0, ry)) : nullptr;
      const uint8_t* from = static_cast<const uint8_t*>(pixels.addr(area.left(), y));
      uint8_t* to = static_cast<uint8_t*>(lit.getAddr(0, y - area.top()));
      for (int x = area.left(); x < area.right(); ++x, from += 4, to += 4) {
        const int rx = x - rim_at.x();
        const uint16_t* p00 = (row0 && rx - 1 >= 0 && rx - 1 < rw) ? (row0 + static_cast<size_t>(rx - 1) * 4) : kZero;
        const uint16_t* p10 = (row0 && rx >= 0 && rx < rw) ? (row0 + static_cast<size_t>(rx) * 4) : kZero;
        const uint16_t* p01 = (row1 && rx - 1 >= 0 && rx - 1 < rw) ? (row1 + static_cast<size_t>(rx - 1) * 4) : kZero;
        const uint16_t* p11 = (row1 && rx >= 0 && rx < rw) ? (row1 + static_cast<size_t>(rx) * 4) : kZero;
        if ((p00[0] | p10[0] | p01[0] | p11[0] | p00[1] | p10[1] | p01[1] | p11[1]) == 0) {
          std::memcpy(to, from, 4);
          continue;
        }
        const float e0 = w00 * p00[0] + w10 * p10[0] + w01 * p01[0] + w11 * p11[0];
        const float e1 = w00 * p00[1] + w10 * p10[1] + w01 * p01[1] + w11 * p11[1];
        blend_pixel(from, e0, e1, to);
      }
    }
  }
  lit.setImmutable();
  return lit.asImage();
}

// The light, shade and shadow of one glass outline at integer-aligned origin, as an image. They depend on nothing behind
// the glass and are positioned subpixel-smoothly at blit time, so scrolling or animating glass draws them once.
struct GlassEdge {
  std::array<float, 9> key{};
  sk_sp<SkImage> rim, shadow;
  SkIPoint rim_at{}, shadow_at{};  // from the shape's origin
};

// Bounded LRU capacity for glass-heavy screens; a shape that changes its size leaves its old outlines behind.
inline constexpr size_t kGlassEdgesKept = 64;

// The shadow and rim of glass. `shadows` keeps the blurs. With `edges` both are kept there as images, for raster
// canvases that only scale and move and draw straight to `pixels`.
inline void paintGlassEdge(
    SkCanvas* canvas, const BackdropMaterial& material, const BackdropShape& shape, std::vector<GlassEdge>* shadows,
    std::vector<GlassEdge>* edges = nullptr, const SkPixmap* pixels = nullptr) {
  using namespace backdrop_detail;
  const Effects* programs = effects();
  const GlassRim* rim = material.rim;
  const uint32_t top = shape.masked_corners & 3;
  const uint32_t bottom = (shape.masked_corners >> 2) & 3;
  if (!rim || top % 3 || bottom % 3) return;
  const float w = shape.rect.width();
  const float h = shape.rect.height();
  const bool is_whole = top + bottom == 6;
  const float opacity = is_whole ? glassShadowOpacity(*rim, w, h) : 0.0f;

  // The blur is kept as an image of a pixel per point, a sixteenth of the blur: a GPU takes long to blur the outline anew.
  const auto draw_kept_shadow = [&](SkCanvas* to, float alpha) {
    const std::array<float, 9> key{w, h, shape.radius, shape.continuous ? 1.0f : 0.0f};
    auto kept = std::find_if(shadows->begin(), shadows->end(), [&](const GlassEdge& one) { return one.key == key; });
    const SkPath outline =
        shape.continuous ? continuousRoundedRect(shape.rect, shape.radius, 15) : SkPath::RRect(shape.rrect);
    constexpr int kReach = static_cast<int>(3 * kGlassShadowSigma);
    if (kept == shadows->end()) {
      const auto surface = SkSurfaces::Raster(SkImageInfo::MakeA8(
          static_cast<int>(std::ceil(w)) + 2 * kReach, static_cast<int>(std::ceil(h)) + 2 * kReach));
      if (!surface) return false;
      SkPaint black;
      black.setAntiAlias(true);
      black.setMaskFilter(SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, kGlassShadowSigma, true));
      surface->getCanvas()->translate(kReach - shape.rect.left(), kReach - shape.rect.top());
      surface->getCanvas()->drawPath(outline, black);
      if (shadows->size() >= kGlassEdgesKept) shadows->pop_back();
      GlassEdge made;
      made.key = key;
      made.shadow = surface->makeImageSnapshot();
      kept = shadows->insert(shadows->begin(), std::move(made));
    } else {
      std::rotate(shadows->begin(), kept, kept + 1);
      kept = shadows->begin();
    }
    SkPaint shadow;
    shadow.setColor4f({0, 0, 0, alpha});
    to->save();
    to->clipPath(outline, SkClipOp::kDifference, true);
    to->drawImage(kept->shadow, shape.rect.left() - kReach, shape.rect.top() - kReach + kGlassShadowOffsetY,
                  SkSamplingOptions(SkFilterMode::kLinear), &shadow);
    to->restore();
    return true;
  };
  const auto draw_shadow = [&](SkCanvas* to, float alpha) {
    const SkPath outline =
        shape.continuous ? continuousRoundedRect(shape.rect, shape.radius, 15) : SkPath::RRect(shape.rrect);
    SkPaint shadow;
    shadow.setAntiAlias(true);
    shadow.setColor4f({0, 0, 0, alpha});
    shadow.setMaskFilter(SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, kGlassShadowSigma, true));
    to->save();
    to->clipPath(outline, SkClipOp::kDifference, true);
    to->translate(0, kGlassShadowOffsetY);
    to->drawPath(outline, shadow);
    to->restore();
  };
  const auto rim_shader = [&] {
    std::vector<float> outline{w, h, rim->shade, top ? 0.0f : 1.0f, bottom ? 0.0f : 1.0f};
    appendCorner(outline, w, h, shape.radius, shape.continuous);
    return programs->rim->makeShader(uniforms(outline), nullptr, 0);
  };
  std::vector<float> light;
  for (const float value : rim->light) light.push_back(value / 255.0f);
  light.push_back(rim->white);
  for (const float value : rim->contact) light.push_back(is_whole ? value : 0.0f);
  light.push_back(material.tinted ? 1.0f : 0.0f);
  SkPaint edge;
  edge.setBlender(programs->rim_blender->makeBlender(uniforms(light)));
  const auto clip_to_reach = [&](SkCanvas* to) {
    // The rim's light is under a quarter of a level this far in: 255 * 0.33 * exp(-0.468 * 14), as kRimShader has it.
    constexpr float kRimReach = 14.0f;
    const float beside_corner = kRimReach + 1.528665f * shape.radius;
    for (const SkVector inset : {SkVector{kRimReach, beside_corner}, SkVector{beside_corner, kRimReach}}) {
      const SkRect untouched = shape.rect.makeInset(inset.x(), inset.y());
      if (!untouched.isEmpty()) to->clipRect(untouched, SkClipOp::kDifference, false);
    }
  };

  if (!edges) {
    if (opacity > 0.0f && !draw_kept_shadow(canvas, opacity)) draw_shadow(canvas, opacity);
    edge.setShader(rim_shader());
    canvas->save();
    clip_to_reach(canvas);
    canvas->drawRect(shape.rect.makeOutset(1, 1), edge);
    canvas->restore();
    return;
  }

  const SkMatrix matrix = canvas->getLocalToDeviceAs3x3();
  const float scale = matrix.getScaleX();
  const SkPoint at = matrix.mapPoint({shape.rect.left(), shape.rect.top()});
  const SkIPoint pixel{static_cast<int>(std::floor(at.x())), static_cast<int>(std::floor(at.y()))};
  const SkVector rest{at.x() - pixel.x(), at.y() - pixel.y()};
  const std::array<float, 9> key{w, h, shape.radius, scale, rim->shade, opacity > 0 ? 1.0f : 0.0f,
                                 shape.continuous ? 1.0f : 0.0f, static_cast<float>(top), static_cast<float>(bottom)};
  auto found = std::find_if(edges->begin(), edges->end(), [&](const GlassEdge& kept) { return kept.key == key; });
  if (found == edges->end()) {
    GlassEdge made;
    made.key = key;
    const auto render = [&](float outset, float down, SkColorType type, SkIPoint* origin, const auto& draw) -> sk_sp<SkImage> {
      const SkIRect area = SkRect::MakeXYWH(0.0f, down * scale, w * scale, h * scale)
                               .makeOutset(outset * scale, outset * scale).roundOut();
      *origin = {area.left(), area.top()};
      const auto surface = SkSurfaces::Raster(
          SkImageInfo::Make(area.size(), type, kPremul_SkAlphaType, canvas->imageInfo().refColorSpace()));
      if (!surface) return nullptr;
      SkCanvas* to = surface->getCanvas();
      to->translate(-area.left(), -area.top());
      to->scale(scale, scale);
      to->translate(-shape.rect.left(), -shape.rect.top());
      draw(to);
      return surface->makeImageSnapshot();
    };
    made.rim = render(1, 0, kR16G16B16A16_unorm_SkColorType, &made.rim_at, [&](SkCanvas* to) {
      SkPaint paint;
      paint.setShader(rim_shader());
      const float fit[20] = {kRimShare, 0, 0, 0, 0, 0, kRimShare, 0, 0, 0, 0, 0, kRimShare, 0, 0, 0, 0, 0, 1, 0};
      paint.setColorFilter(SkColorFilters::Matrix(fit, SkColorFilters::Clamp::kNo));
      clip_to_reach(to);
      // Nor is there light within the corners: an arc of the length of the corner's side lies inside of any corner.
      const SkRect inner = shape.rect.makeInset(15, 15);
      const float bend = std::max(1.528665f * shape.radius - 15.0f, 0.0f);
      if (!inner.isEmpty()) to->clipRRect(SkRRect::MakeRectXY(inner, bend, bend), SkClipOp::kDifference, false);
      to->drawRect(shape.rect.makeOutset(1, 1), paint);
    });
    if (opacity > 0.0f) {
      made.shadow = render(3 * kGlassShadowSigma, kGlassShadowOffsetY, kAlpha_8_SkColorType, &made.shadow_at,
                           [&](SkCanvas* to) {
                             if (!draw_kept_shadow(to, 1.0f)) draw_shadow(to, 1.0f);
                           });
    }
    if (!made.rim || (opacity > 0.0f && !made.shadow)) return paintGlassEdge(canvas, material, shape, shadows);
    if (edges->size() >= kGlassEdgesKept) edges->pop_back();
    found = edges->insert(edges->begin(), std::move(made));
  } else {
    std::rotate(edges->begin(), found, found + 1);
    found = edges->begin();
  }
  canvas->save();
  clip_to_reach(canvas);
  canvas->resetMatrix();
  if (found->shadow) {
    SkPaint shadow;
    shadow.setColor4f({0, 0, 0, opacity});
    canvas->drawImage(found->shadow, at.x() + found->shadow_at.x(), at.y() + found->shadow_at.y(),
                      SkSamplingOptions(SkFilterMode::kLinear), &shadow);
  }
  SkPixmap rim_pixels;
  found->rim->peekPixels(&rim_pixels);
  const SkIPoint rim_at{pixel.x() + found->rim_at.x(), pixel.y() + found->rim_at.y()};
  const SkIRect all = SkIRect::MakeXYWH(
      rim_at.x(), rim_at.y(), rim_pixels.width() + (rest.x() > 0.0f ? 1 : 0),
      rim_pixels.height() + (rest.y() > 0.0f ? 1 : 0));
  // The top and bottom with the corners, and what is left of the sides.
  const int corner = std::min(static_cast<int>(std::ceil((15.0f + 1.528665f * shape.radius) * scale)), (all.height() + 1) / 2);
  const int side = std::min(static_cast<int>(std::ceil(15.0f * scale)), (all.width() + 1) / 2);
  const SkIRect strips[] = {
      SkIRect::MakeLTRB(all.left(), all.top(), all.right(), all.top() + corner),
      SkIRect::MakeLTRB(all.left(), all.bottom() - corner, all.right(), all.bottom()),
      SkIRect::MakeLTRB(all.left(), all.top() + corner, all.left() + side, all.bottom() - corner),
      SkIRect::MakeLTRB(all.right() - side, all.top() + corner, all.right(), all.bottom() - corner),
  };
  const SkIRect bounds = canvas->getDeviceClipBounds();
  for (size_t i = 0; i < 4; ++i) {
    SkIRect strip = strips[i];
    if (i == 1) strip.fTop = std::max(strip.top(), strips[0].bottom());
    if (strip.isEmpty() || !strip.intersect(bounds) || !strip.intersect(pixels->bounds())) continue;
    if (const auto lit = blendRim(*pixels, rim_pixels, rim_at, rest, light, strip)) canvas->drawImage(lit, strip.left(), strip.top());
  }
  canvas->restore();
}

// Replaces what is behind a shape by what the material shows of it, and gives glass its shadow and rim. Returns false, with
// nothing drawn, where Skia cannot run the programs.
inline bool paintBackdropMaterial(
    SkCanvas* canvas, const BackdropMaterial& material, const BackdropShape& shape, std::vector<GlassEdge>* shadows) {
  using namespace backdrop_detail;
  const Effects* programs = effects();
  if (!programs) return false;
  const float w = shape.rect.width();
  const float h = shape.rect.height();

  sk_sp<SkImageFilter> ground;
  if (material.in_bounds) {
    ground = SkImageFilters::Blend(
        SkBlendMode::kDstIn, nullptr,
        SkImageFilters::Shader(programs->bounds->makeShader(uniforms({w, h}), nullptr, 0)));
  }
  const sk_sp<SkImageFilter> blur =
      SkImageFilters::Blur(shape.sigma, shape.sigma, SkTileMode::kDecal, std::move(ground));
  std::vector<float> values;
  for (const float value : material.tone) values.push_back(value / 255.0f);
  values.push_back(material.chroma);
  values.insert(values.end(), material.sharp.begin(), material.sharp.end());
  values.insert(values.end(), material.base.begin(), material.base.end());
  values.insert(values.end(), material.by_luma.begin(), material.by_luma.end());
  SkPaint surface;
  surface.setBlender(programs->blender->makeBlender(uniforms(values)));

  canvas->save();
  if (shape.continuous) {
    canvas->clipPath(continuousRoundedRect(shape.rect, shape.radius, shape.masked_corners), true);
  } else {
    canvas->clipRRect(shape.rrect, true);
  }
  canvas->saveLayer(SkCanvas::SaveLayerRec(&shape.rect, &surface, blur.get(), 0));
  canvas->restore();
  canvas->restore();

  paintGlassEdge(canvas, material, shape, shadows);
  return true;
}

// paintBackdropMaterial for a raster canvas that draws straight to `pixels`, without the general image filters: the ground is
// averaged into cells of an eighth of the blur, blurred there and enlarged. Returns false, with nothing drawn, for shapes
// that are turned or that have no blur worth the cells.
inline bool paintBackdropMaterialRaster(
    SkCanvas* canvas, const SkPixmap& pixels, const BackdropMaterial& material, const BackdropShape& shape,
    std::vector<GlassEdge>& edges, std::vector<GlassEdge>& shadows) {
  using namespace backdrop_detail;
  const Effects* programs = effects();
  const SkMatrix matrix = canvas->getLocalToDeviceAs3x3();
  const float scale = matrix.getScaleX();
  const bool is_bgra = pixels.colorType() == kBGRA_8888_SkColorType;
  if (!programs || !matrix.isScaleTranslate() || scale <= 0 || std::fabs(scale - matrix.getScaleY()) > 1e-4f ||
      (!is_bgra && pixels.colorType() != kRGBA_8888_SkColorType)) {
    return false;
  }
  const float sigma = shape.sigma * scale;
  const int cell = static_cast<int>(sigma / 8.0f);
  if (cell < 1) return false;
  const SkRect device = matrix.mapRect(shape.rect);
  const SkIRect whole = SkIRect::MakeWH(pixels.width(), pixels.height());
  SkIRect out = device.roundOut();
  if (!out.intersect(canvas->getDeviceClipBounds()) || !out.intersect(whole)) return true;

  // 1. Cells of averaged ground. The grid starts at the shape, so that a partial repaint has the same cells as a full one.
  const int reach = static_cast<int>(std::ceil(3.0f * sigma));
  SkIRect source = device.round();
  if (material.in_bounds) {
    if (!source.intersect(whole)) return true;
  } else {
    source.outset(reach, reach);
  }
  // Outside of the canvas Skia repeats its outermost pixels.
  const auto within = [](int low, int high, int size) {
    low = std::clamp(low, 0, size - 1);
    return std::pair<int, int>(low, std::clamp(high, low + 1, size));
  };
  const int margin = reach / cell + 1;  // what the averages carry out of the source and back
  const SkIPoint origin{source.left() - margin * cell, source.top() - margin * cell};
  const int cols = (source.width() + cell - 1) / cell + 2 * margin;
  const int rows = (source.height() + cell - 1) / cell + 2 * margin;
  std::vector<float> cells(static_cast<size_t>(cols) * rows * 4);
  for (int row = margin; row < rows - margin; ++row) {
    const int cell_top = origin.y() + row * cell;
    const int cell_h = std::min(cell, source.bottom() - cell_top);
    const auto [y0, y1] = within(cell_top, cell_top + cell_h, whole.height());
    float* to = &cells[(static_cast<size_t>(row) * cols + margin) * 4];
    for (int col = margin; col < cols - margin; ++col, to += 4) {
      const int cell_left = origin.x() + col * cell;
      const int cell_w = std::min(cell, source.right() - cell_left);
      const auto [x0, x1] = within(cell_left, cell_left + cell_w, whole.width());
      const float covered = static_cast<float>(cell_w * cell_h) / static_cast<float>(cell * cell);
      uint32_t sum[3] = {0, 0, 0};
      for (int y = y0; y < y1; ++y) {
        const uint8_t* at = static_cast<const uint8_t*>(pixels.addr(x0, y));
        for (int x = x0; x < x1; ++x, at += 4) { sum[0] += at[0]; sum[1] += at[1]; sum[2] += at[2]; }
      }
      const float share = covered / (255.0f * static_cast<float>((x1 - x0) * (y1 - y0)));
      for (int i = 0; i < 3; ++i) to[i] = static_cast<float>(sum[is_bgra ? 2 - i : i]) * share;
      to[3] = covered;
    }
  }

  // 2. Skia's raster blur, three running averages this wide on each axis, so that all painters without a GPU agree. The
  // fourth channel is the share of the ground that lies within the source.
  // The cells and the enlarging blur by a quarter of a cell squared themselves, which is one off the square of the width.
  constexpr float kPi = 3.14159265358979323846f;
  const float width = std::floor(sigma * 3.0f * std::sqrt(2.0f * kPi) / 4.0f + 0.5f) / cell;
  const float half = std::sqrt(width * width - 1.0f) / 2.0f;
  std::vector<float> sums;
  const auto blur = [&](int lines, int length, int line_step, int step) {
    sums.assign(static_cast<size_t>(length + 1) * 4, 0.0f);
    for (int line = 0; line < lines; ++line) {
      float* first = &cells[static_cast<size_t>(line) * line_step];
      for (int box = 0; box < 3; ++box) {
        const float* p = first;
        for (int at = 0; at < length; ++at, p += step) {
          for (int i = 0; i < 4; ++i) sums[(at + 1) * 4 + i] = sums[at * 4 + i] + p[i];
        }
        const auto edge = [&](float at) {
          at = std::clamp(at, 0.0f, static_cast<float>(length));
          const int low = std::min(static_cast<int>(at), length - 1);
          return std::pair<const float*, float>(&sums[static_cast<size_t>(low) * 4], at - static_cast<float>(low));
        };
        float* to = first;
        for (int at = 0; at < length; ++at, to += step) {
          const auto [a, a_part] = edge(at + 0.5f - half);
          const auto [b, b_part] = edge(at + 0.5f + half);
          for (int i = 0; i < 4; ++i) {
            to[i] = (b[i] + (b[i + 4] - b[i]) * b_part - a[i] - (a[i + 4] - a[i]) * a_part) / (2.0f * half);
          }
        }
      }
    }
  };
  blur(rows, cols, cols * 4, 4);
  blur(cols, rows, 4, cols * 4);
  for (size_t i = 0; i < cells.size(); i += 4) {
    const float share = cells[i + 3] > 1e-4f ? 1.0f / cells[i + 3] : 0.0f;
    for (int channel = 0; channel < 3; ++channel) cells[i + channel] *= share;
  }

  // 3. What the material shows of the ground, by kMaterialBlender with its curve in a table.
  constexpr int kSteps = 2048;
  std::array<float, kSteps + 1> tone;
  for (int i = 0; i <= kSteps; ++i) {
    const float at = static_cast<float>(i) * 16.0f / kSteps;
    const int from = std::min(static_cast<int>(at), 15);
    tone[i] = (material.tone[from] + (material.tone[from + 1] - material.tone[from]) * (at - from)) / 255.0f;
  }
  // Colors are in the order of the pixels' bytes.
  const auto ordered = [is_bgra](const std::array<float, 3>& rgb) {
    return is_bgra ? Float4{rgb[2], rgb[1], rgb[0], 0} : Float4{rgb[0], rgb[1], rgb[2], 0};
  };
  const Float4 to_luma = ordered({0.2126f, 0.7152f, 0.0722f}), base = ordered(material.base), by_luma = ordered(material.by_luma);
  const auto shown = [&](Float4 ground) {
    const Float4 parts = ground * to_luma;
    const float luma = parts[0] + parts[1] + parts[2];
    const float value = tone[static_cast<int>(std::clamp(luma, 0.0f, 1.0f) * kSteps + 0.5f)] - material.chroma * luma;
    return clamped(value + material.chroma * ground + base + by_luma * luma);
  };
  SkBitmap bitmap;
  if (!bitmap.tryAllocPixels(pixels.info().makeWH(out.width(), out.height()))) return false;
  const auto place = [cell](int at, int origin, int count) {
    const float f = std::clamp((static_cast<float>(at - origin) + 0.5f) / cell - 0.5f, 0.0f, static_cast<float>(count - 1));
    const int low = std::min(static_cast<int>(f), std::max(0, count - 2));
    return std::pair<int, float>(low, f - static_cast<float>(low));
  };
  const bool has_sharp = material.sharp[0] > 0 || material.sharp[1] > 0;
  std::vector<Float4> line(cols);
  std::vector<std::pair<int, float>> places;
  for (int x = out.left(); x < out.right(); ++x) places.push_back(place(x, origin.x(), cols));
  for (int y = out.top(); y < out.bottom(); ++y) {
    const auto [row, down] = place(y, origin.y(), rows);
    const float* above = &cells[static_cast<size_t>(row) * cols * 4];
    for (int i = 0; i < cols; ++i) {
      const Float4 a = loadFloats(above + i * 4), b = loadFloats(above + (i + cols) * 4);
      line[i] = a + (b - a) * down;
    }
    const uint8_t* ground = static_cast<const uint8_t*>(pixels.addr(out.left(), y));
    uint8_t* to = static_cast<uint8_t*>(bitmap.getAddr(0, y - out.top()));
    for (const auto& [col, along] : places) {
      Float4 color = shown(line[col] + (line[col + 1] - line[col]) * along);
      if (has_sharp) {
        const Float4 step = shown(loadBytes(ground)) - color;
        color += step * selectPositive(step, material.sharp[0], material.sharp[1]);
      }
      storeOpaque(color, to);
      ground += 4;
      to += 4;
    }
  }
  bitmap.setImmutable();
  canvas->save();
  if (shape.continuous) {
    canvas->clipPath(continuousRoundedRect(shape.rect, shape.radius, shape.masked_corners), true);
  } else {
    canvas->clipRRect(shape.rrect, true);
  }
  canvas->resetMatrix();
  canvas->drawImage(bitmap.asImage(), out.left(), out.top());
  canvas->restore();
  paintGlassEdge(canvas, material, shape, &shadows, &edges, &pixels);
  return true;
}

}  // namespace openpeach
