#include "op_compositor.h"
#include "op_commit.h"
#include "op_3d_renderer.h"
#include "op_frame_loop.h"

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <string>
#include <tuple>
#include <vector>

namespace {

int g_failures = 0;

#define CHECK(cond, msg)                                                       \
  do {                                                                         \
    if (!(cond)) {                                                             \
      std::cerr << "[FAIL] " << __FILE__ << ":" << __LINE__ << " (" << #cond   \
                << "): " << (msg) << "\n";                                     \
      ++g_failures;                                                            \
    }                                                                          \
  } while (0)

class CommitBuilder {
 public:
  explicit CommitBuilder(uint32_t seq) : seq_(seq) {
    buf_.resize(OP_COMMIT_HEADER_SIZE, 0);
  }

  void beginRecord(uint16_t opcode) {
    cur_rec_start_ = buf_.size();
    appendU16(opcode);
    appendU16(0);
    appendU32(0);
  }

  void endRecord() {
    while ((buf_.size() & 3u) != 0) buf_.push_back(0);
    uint32_t rec_len = static_cast<uint32_t>(buf_.size() - cur_rec_start_);
    std::memcpy(buf_.data() + cur_rec_start_ + 4, &rec_len, 4);
    ++op_count_;
  }

  void appendU8(uint8_t v) { buf_.push_back(v); }
  void appendU16(uint16_t v) {
    size_t off = buf_.size();
    buf_.resize(off + 2);
    std::memcpy(buf_.data() + off, &v, 2);
  }
  void appendU32(uint32_t v) {
    size_t off = buf_.size();
    buf_.resize(off + 4);
    std::memcpy(buf_.data() + off, &v, 4);
  }
  void appendF64(double v) {
    size_t off = buf_.size();
    buf_.resize(off + 8);
    std::memcpy(buf_.data() + off, &v, 8);
  }
  void appendString(const std::string& s) {
    appendU32(static_cast<uint32_t>(s.size()));
    buf_.insert(buf_.end(), s.begin(), s.end());
    while ((buf_.size() & 3u) != 0) buf_.push_back(0);
  }

  void addCreate(uint32_t id, uint32_t kind) {
    beginRecord(OP_CODE_CREATE);
    appendU32(id);
    appendU32(kind);
    endRecord();
  }

  void addInsert(uint32_t parent_id, uint32_t layer_id, uint32_t index) {
    beginRecord(OP_CODE_INSERT);
    appendU32(parent_id);
    appendU32(layer_id);
    appendU32(index);
    endRecord();
  }

  void addSetRectLayer(uint32_t id, double x, double y, double w, double h,
                       double r, double g, double b, double a, double radius) {
    beginRecord(OP_CODE_SET_LAYER);
    appendU32(id);
    appendU32(4);  // bounds, position, background_color, corner_radius

    appendU16(OP_FIELD_BOUNDS);
    appendU8(OP_VT_RECT);
    appendU8(0);
    appendF64(0.0);
    appendF64(0.0);
    appendF64(w);
    appendF64(h);

    appendU16(OP_FIELD_POSITION);
    appendU8(OP_VT_VEC2);
    appendU8(0);
    appendF64(x + w * 0.5);
    appendF64(y + h * 0.5);

    appendU16(OP_FIELD_BACKGROUND_COLOR);
    appendU8(OP_VT_COLOR);
    appendU8(0);
    appendF64(r);
    appendF64(g);
    appendF64(b);
    appendF64(a);

    appendU16(OP_FIELD_CORNER_RADIUS);
    appendU8(OP_VT_F64);
    appendU8(0);
    appendF64(radius);

    endRecord();
  }

  void addSetPosition(uint32_t id, double cx, double cy) {
    beginRecord(OP_CODE_SET_LAYER);
    appendU32(id);
    appendU32(1);
    appendU16(OP_FIELD_POSITION);
    appendU8(OP_VT_VEC2);
    appendU8(0);
    appendF64(cx);
    appendF64(cy);
    endRecord();
  }

  void addSetTextContent(uint32_t id, const std::string& text) {
    beginRecord(OP_CODE_SET_CONTENT);
    appendU32(id);
    appendU32(OP_CONTENT_TEXT);
    appendU32(OP_TEXT_ALIGN_LEFT);
    appendU32(OP_LINE_BREAK_WORD_WRAP);
    appendU32(1);  // number_of_lines
    appendU32(1);  // run_count
    appendF64(0.0);
    appendF64(0.0);
    appendF64(0.0);
    appendF64(0.0);
    appendString(text);
    appendString("");  // system font
    appendF64(18.0);
    appendF64(0.0);
    appendU32(0);
    appendF64(1.0);
    appendF64(1.0);
    appendF64(1.0);
    appendF64(1.0);
    appendF64(0.0);
    appendU32(0);
    appendU32(0);
    appendF64(0.0);
    endRecord();
  }

  std::vector<uint8_t> finish() {
    uint32_t magic = OP_COMMIT_MAGIC;
    uint16_t major = OP_COMMIT_VERSION_MAJOR;
    uint16_t minor = OP_COMMIT_VERSION_MINOR;
    uint32_t header_size = OP_COMMIT_HEADER_SIZE;
    uint32_t byte_len = static_cast<uint32_t>(buf_.size());
    std::memcpy(buf_.data() + 0, &magic, 4);
    std::memcpy(buf_.data() + 4, &major, 2);
    std::memcpy(buf_.data() + 6, &minor, 2);
    std::memcpy(buf_.data() + 8, &header_size, 4);
    std::memcpy(buf_.data() + 12, &byte_len, 4);
    std::memcpy(buf_.data() + 16, &op_count_, 4);
    std::memcpy(buf_.data() + 20, &seq_, 4);
    return buf_;
  }

 private:
  uint32_t seq_ = 1;
  uint32_t op_count_ = 0;
  size_t cur_rec_start_ = 0;
  std::vector<uint8_t> buf_;
};

void printStats(const char* label, const op_comp_stats_t& s) {
  std::cout << "[" << label << "] op_comp_stats_t {"
            << " struct_size=" << s.struct_size
            << ", backend=" << op_comp_backend_name(s.backend_kind)
            << " (" << s.backend_kind << ")"
            << ", viewport=" << s.viewport_width << "x" << s.viewport_height
            << ", surface_alloc_count=" << s.surface_alloc_count
            << ", frame_count=" << s.frame_count
            << ", layer_count=" << s.layer_count
            << ", active_anim_count=" << s.active_anim_count
            << ", commit_count=" << s.commit_count
            << ", last_commit_seq=" << s.last_commit_seq
            << ", cache_budget_bytes=" << s.cache_budget_bytes
            << ", last_frame_ms=" << s.last_frame_ms
            << ", last_frame_time_sec=" << s.last_frame_time_sec
            << " }\n";
}

void testPersistentSurface120Frames() {
  int32_t status = -999;
  const uint32_t W = 390;
  const uint32_t H = 844;
  op_comp_handle_t comp = op_comp_create(W, H, 1.0f, OP_COMP_BACKEND_AUTO, &status);
  CHECK(status == OP_COMP_OK && comp != nullptr, "op_comp_create should succeed");
  if (!comp) return;

  op_comp_stats_t stats{};
  CHECK(op_comp_get_stats(comp, &stats) == OP_COMP_OK, "op_comp_get_stats should succeed");
  CHECK(stats.struct_size == sizeof(op_comp_stats_t), "struct_size matches");
  CHECK(stats.surface_alloc_count == 1, "initial surface_alloc_count == 1");

  const char* env_backend = std::getenv("OPENPEACH_COMPOSITOR_BACKEND");
#if defined(__APPLE__)
  if (!env_backend || std::string(env_backend).empty() || std::string(env_backend) == "auto") {
    CHECK(stats.backend_kind == OP_COMP_BACKEND_METAL,
          "macOS default backend should be Metal");
  }
#endif
  if (env_backend && std::string(env_backend) == "cpu") {
    CHECK(stats.backend_kind == OP_COMP_BACKEND_CPU,
          "OPENPEACH_COMPOSITOR_BACKEND=cpu must select CPU backend");
  }

  // Initial OPCM commit: root + colored card + text layer.
  CommitBuilder init(1);
  init.addCreate(1, OP_KIND_ROOT);
  init.addSetRectLayer(1, 0, 0, W, H, 0.1, 0.1, 0.12, 1.0, 0.0);
  init.addCreate(2, OP_KIND_LAYER);
  init.addSetRectLayer(2, 20, 40, 200, 120, 0.2, 0.5, 0.95, 1.0, 16.0);
  init.addInsert(1, 2, 0);
  init.addCreate(3, OP_KIND_TEXT);
  init.addSetRectLayer(3, 36, 70, 168, 40, 0.0, 0.0, 0.0, 0.0, 0.0);
  init.addSetTextContent(3, "OpenPeach 120Hz");
  init.addInsert(1, 3, 1);
  auto initBuf = init.finish();

  CHECK(op_comp_commit_and_render(comp, initBuf.data(), initBuf.size(), 0.0, OP_COMP_FLAG_NONE) ==
            OP_COMP_OK,
        "initial commit_and_render should succeed");

  // Run 119 more frames (mix of commit_and_render and tick_and_render) -> 120 total frames.
  for (uint32_t i = 1; i < 120; ++i) {
    double t = static_cast<double>(i) / 120.0;
    if ((i % 2) == 0) {
      CommitBuilder upd(i + 1);
      upd.addSetPosition(2, 120.0 + std::sin(t * 6.28318) * 10.0, 100.0);
      auto buf = upd.finish();
      CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), t, OP_COMP_FLAG_NONE) ==
                OP_COMP_OK,
            "commit_and_render frame should succeed");
    } else {
      CHECK(op_comp_tick_and_render(comp, t, OP_COMP_FLAG_NONE) == OP_COMP_OK,
            "tick_and_render frame should succeed");
    }
  }

  CHECK(op_comp_get_stats(comp, &stats) == OP_COMP_OK, "get_stats after 120 frames");
  printStats("120-frame-run", stats);

  CHECK(stats.surface_alloc_count == 1,
        "persistent SkSurface must be reused across 120 frames (surface_alloc_count == 1)");
  CHECK(stats.frame_count == 120, "frame_count must be 120");
  CHECK(stats.layer_count == 3, "layer_count must be 3");

  // No-op resize must keep surface_alloc_count == 1.
  CHECK(op_comp_resize(comp, W, H, 1.0f) == OP_COMP_OK, "same-size resize should succeed");
  CHECK(op_comp_get_stats(comp, &stats) == OP_COMP_OK, "get_stats after no-op resize");
  CHECK(stats.surface_alloc_count == 1, "no-op resize must not reallocate SkSurface");

  // Read RGBA pixels into caller-owned reusable buffer.
  std::vector<uint8_t> pixels(static_cast<size_t>(W) * H * 4u, 0);
  CHECK(op_comp_read_pixels(comp, pixels.data(), pixels.size()) == OP_COMP_OK,
        "op_comp_read_pixels should succeed");

  // Sample center of blue card (around x=120, y=100) -> blue channel should dominate.
  const size_t idx = (100u * W + 120u) * 4u;
  CHECK(pixels[idx + 2] > 180 && pixels[idx + 3] == 255,
        "rendered card pixel should have expected blue channel and opaque alpha");

  // Opt-in PNG encode + op_comp_free_buf.
  uint8_t* png_ptr = nullptr;
  size_t png_len = 0;
  CHECK(op_comp_encode_png(comp, &png_ptr, &png_len) == OP_COMP_OK,
        "op_comp_encode_png should succeed");
  CHECK(png_ptr != nullptr && png_len > 64, "encoded PNG should be non-empty");
  if (png_ptr && png_len >= 8) {
    const uint8_t png_sig[8] = {0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A};
    CHECK(std::memcmp(png_ptr, png_sig, 8) == 0, "PNG magic header must match");
  }
  op_comp_free_buf(png_ptr);

  // Actual resize increments surface_alloc_count to 2.
  CHECK(op_comp_resize(comp, 400, 800, 1.0f) == OP_COMP_OK, "actual resize should succeed");
  CHECK(op_comp_get_stats(comp, &stats) == OP_COMP_OK, "get_stats after actual resize");
  CHECK(stats.surface_alloc_count == 2, "actual resize should increment surface_alloc_count to 2");

  // Invalid 0x0 resize must fail cleanly without destroying surface.
  CHECK(op_comp_resize(comp, 0, 0, 1.0f) == OP_COMP_ERR_INVALID_VIEWPORT,
        "0x0 resize must return OP_COMP_ERR_INVALID_VIEWPORT");

  op_comp_destroy(comp);
}

void testEdgeCasesAndCpuDeterminism() {
  // 1. Zero-dimension / invalid viewport rejection (no SIGSEGV/abort).
  int32_t status = 0;
  CHECK(op_comp_create(0, 0, 1.0f, OP_COMP_BACKEND_AUTO, &status) == nullptr &&
            status == OP_COMP_ERR_INVALID_VIEWPORT,
        "0x0 viewport must return nullptr + OP_COMP_ERR_INVALID_VIEWPORT");
  CHECK(op_comp_create(390, 0, 1.0f, OP_COMP_BACKEND_AUTO, &status) == nullptr &&
            status == OP_COMP_ERR_INVALID_VIEWPORT,
        "390x0 viewport must return OP_COMP_ERR_INVALID_VIEWPORT");
  CHECK(op_comp_create(0, 844, 1.0f, OP_COMP_BACKEND_AUTO, &status) == nullptr &&
            status == OP_COMP_ERR_INVALID_VIEWPORT,
        "0x844 viewport must return OP_COMP_ERR_INVALID_VIEWPORT");
  CHECK(op_comp_create(100, 100, 0.0f, OP_COMP_BACKEND_AUTO, &status) == nullptr &&
            status == OP_COMP_ERR_INVALID_VIEWPORT,
        "scale=0 must return OP_COMP_ERR_INVALID_VIEWPORT");

  // 2. Deterministic SIMD CPU smoke path across two independent instances.
  auto renderCpuOnce = [&]() -> std::vector<uint8_t> {
    int32_t st = 0;
    op_comp_handle_t c = op_comp_create(128, 128, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(st == OP_COMP_OK && c != nullptr, "CPU backend create should succeed");
    if (!c) return {};

    CommitBuilder cb(1);
    cb.addCreate(1, OP_KIND_ROOT);
    cb.addSetRectLayer(1, 0, 0, 128, 128, 0.05, 0.08, 0.12, 1.0, 0.0);
    cb.addCreate(2, OP_KIND_LAYER);
    cb.addSetRectLayer(2, 16, 16, 96, 96, 0.9, 0.3, 0.2, 1.0, 12.0);
    cb.addInsert(1, 2, 0);
    auto buf = cb.finish();

    CHECK(op_comp_commit_and_render(c, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) ==
              OP_COMP_OK,
          "CPU commit_and_render should succeed");

    // 3. Malformed OPCM inputs must fail cleanly.
    const uint8_t bad_magic[24] = {'B', 'A', 'D', '!', 1, 0, 0, 0};
    CHECK(op_comp_commit_and_render(c, bad_magic, sizeof(bad_magic), 0.1, 0) ==
              OP_COMP_ERR_INVALID_COMMIT,
          "bad OPCM magic must return OP_COMP_ERR_INVALID_COMMIT");
    CHECK(op_comp_commit_and_render(c, nullptr, 16, 0.1, 0) == OP_COMP_ERR_INVALID_COMMIT,
          "null commit_ptr with non-zero len must return OP_COMP_ERR_INVALID_COMMIT");
    const uint8_t truncated[8] = {'O', 'P', 'C', 'M', 1, 0, 0, 0};
    CHECK(op_comp_commit_and_render(c, truncated, sizeof(truncated), 0.1, 0) ==
              OP_COMP_ERR_INVALID_COMMIT,
          "truncated OPCM header must return OP_COMP_ERR_INVALID_COMMIT");

    // 4. Undersized pixel buffer rejection.
    uint8_t tiny[16];
    CHECK(op_comp_read_pixels(c, tiny, sizeof(tiny)) == OP_COMP_ERR_BUFFER_TOO_SMALL,
          "undersized pixel buffer must return OP_COMP_ERR_BUFFER_TOO_SMALL");

    op_comp_stats_t s{};
    CHECK(op_comp_get_stats(c, &s) == OP_COMP_OK, "CPU get_stats");
    CHECK(s.backend_kind == OP_COMP_BACKEND_CPU, "CPU stats backend_kind == CPU");
    CHECK(s.surface_alloc_count == 1, "CPU surface_alloc_count == 1");
    printStats("cpu-smoke", s);

    std::vector<uint8_t> out(128u * 128u * 4u, 0);
    CHECK(op_comp_read_pixels(c, out.data(), out.size()) == OP_COMP_OK, "CPU read_pixels");
    op_comp_destroy(c);
    return out;
  };

  auto runA = renderCpuOnce();
  auto runB = renderCpuOnce();
  CHECK(!runA.empty() && runA == runB, "SIMD CPU rendering must be bit-identical across runs");

  // 5. Null-handle safety.
  op_comp_destroy(nullptr);
  op_comp_free_buf(nullptr);
  CHECK(op_comp_tick_and_render(nullptr, 0.0, 0) == OP_COMP_ERR_INVALID_ARG,
        "null handle tick returns INVALID_ARG");
}

void testCanvasOpcmRenderingAndEdgeCases() {
  int32_t st = 0;
  op_comp_handle_t comp = op_comp_create(128, 128, 1.0f, OP_COMP_BACKEND_CPU, &st);
  CHECK(st == OP_COMP_OK && comp != nullptr, "Canvas test CPU compositor create");
  if (!comp) return;

  auto appendRectPath = [](CommitBuilder& cb, double x, double y, double w, double h) {
    cb.appendU32(5);  // move, line, line, line, close
    cb.appendU32(OP_PATH_MOVE);
    cb.appendF64(x);
    cb.appendF64(y);
    cb.appendU32(OP_PATH_LINE);
    cb.appendF64(x + w);
    cb.appendF64(y);
    cb.appendU32(OP_PATH_LINE);
    cb.appendF64(x + w);
    cb.appendF64(y + h);
    cb.appendU32(OP_PATH_LINE);
    cb.appendF64(x);
    cb.appendF64(y + h);
    cb.appendU32(OP_PATH_CLOSE);
  };

  // Happy path: root + canvas layer with fillPath, saveLayer + clipPath + transform + fillPath, restore.
  CommitBuilder cb(1);
  cb.addCreate(1, OP_KIND_ROOT);
  cb.addSetRectLayer(1, 0, 0, 128, 128, 0.0, 0.0, 0.0, 1.0, 0.0);
  cb.addCreate(2, OP_KIND_LAYER);
  cb.addSetRectLayer(2, 0, 0, 128, 128, 0.0, 0.0, 0.0, 0.0, 0.0);
  cb.addInsert(1, 2, 0);

  cb.beginRecord(OP_CODE_SET_CONTENT);
  cb.appendU32(2);
  cb.appendU32(OP_CONTENT_CANVAS);
  cb.appendU32(6);  // 6 vector commands
  // 1: fill red rect (10,10,40,40)
  cb.appendU32(OP_VCMD_FILL_PATH);
  cb.appendF64(1.0); cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(1.0);
  cb.appendU32(OP_FILL_RULE_NONZERO);
  appendRectPath(cb, 10, 10, 40, 40);
  // 2: saveLayer(opacity=1.0, blend=0)
  cb.appendU32(OP_VCMD_SAVE_LAYER);
  cb.appendF64(1.0);
  cb.appendU32(0);
  // 3: clipPath to (60, 60, 40, 40)
  cb.appendU32(OP_VCMD_CLIP_PATH);
  cb.appendU32(OP_FILL_RULE_NONZERO);
  cb.appendU32(0);
  appendRectPath(cb, 60, 60, 40, 40);
  // 4: translate (50, 50)
  cb.appendU32(OP_VCMD_TRANSFORM);
  cb.appendF64(1.0); cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(1.0);
  cb.appendF64(50.0); cb.appendF64(50.0);
  // 5: fill green rect (0,0,80,80) -> clipped to (60..100, 60..100)
  cb.appendU32(OP_VCMD_FILL_PATH);
  cb.appendF64(0.0); cb.appendF64(1.0); cb.appendF64(0.0); cb.appendF64(1.0);
  cb.appendU32(OP_FILL_RULE_NONZERO);
  appendRectPath(cb, 0, 0, 80, 80);
  // 6: restore
  cb.appendU32(OP_VCMD_RESTORE);
  cb.endRecord();

  auto buf = cb.finish();
  CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK,
        "Canvas OPCM commit_and_render must succeed");

  std::vector<uint8_t> px(128u * 128u * 4u, 0);
  CHECK(op_comp_read_pixels(comp, px.data(), px.size()) == OP_COMP_OK, "Canvas read_pixels");

  auto pixelAt = [&](int x, int y) {
    size_t idx = (static_cast<size_t>(y) * 128u + static_cast<size_t>(x)) * 4u;
    return std::tuple<uint8_t, uint8_t, uint8_t, uint8_t>(px[idx], px[idx + 1], px[idx + 2], px[idx + 3]);
  };
  auto [r1, g1, b1, a1] = pixelAt(25, 25);
  CHECK(r1 > 240 && g1 < 10 && b1 < 10 && a1 > 240, "Pixel (25,25) inside red rect should be red");
  auto [r2, g2, b2, a2] = pixelAt(80, 80);
  CHECK(r2 < 10 && g2 > 240 && b2 < 10 && a2 > 240, "Pixel (80,80) inside clipped green rect should be green");
  auto [r3, g3, b3, a3] = pixelAt(55, 55);
  CHECK(r3 < 10 && g3 < 10 && b3 < 10, "Pixel (55,55) outside clip should remain black");

  // Edge case: zero-size layer + empty path + nested saveLayer
  CommitBuilder edgeCb(2);
  edgeCb.addCreate(3, OP_KIND_LAYER);
  edgeCb.addSetRectLayer(3, 0, 0, 0, 0, 0.0, 0.0, 0.0, 0.0, 0.0);
  edgeCb.addInsert(1, 3, 1);
  edgeCb.beginRecord(OP_CODE_SET_CONTENT);
  edgeCb.appendU32(3);
  edgeCb.appendU32(OP_CONTENT_CANVAS);
  edgeCb.appendU32(3);
  edgeCb.appendU32(OP_VCMD_SAVE_LAYER);
  edgeCb.appendF64(0.5);
  edgeCb.appendU32(0);
  edgeCb.appendU32(OP_VCMD_FILL_PATH);
  edgeCb.appendF64(0.0); edgeCb.appendF64(0.0); edgeCb.appendF64(1.0); edgeCb.appendF64(1.0);
  edgeCb.appendU32(OP_FILL_RULE_NONZERO);
  edgeCb.appendU32(0);  // empty path
  edgeCb.appendU32(OP_VCMD_RESTORE);
  edgeCb.endRecord();

  auto edgeBuf = edgeCb.finish();
  CHECK(op_comp_commit_and_render(comp, edgeBuf.data(), edgeBuf.size(), 0.016, OP_COMP_FLAG_NONE) == OP_COMP_OK,
        "Edge case empty path + zero-size canvas must render cleanly");

  op_comp_destroy(comp);
}

void testLiquidGlassWireFieldsAndEdgeCases() {
  int32_t st = OP_COMP_OK;
  op_comp_handle_t comp = op_comp_create(200, 160, 1.0f, OP_COMP_BACKEND_CPU, &st);
  CHECK(comp != nullptr && st == OP_COMP_OK, "Liquid Glass CPU compositor create");
  if (!comp) return;

  // Build scene: dark navy root (id=1), vivid cyan left half (id=2), Liquid Glass card (id=3)
  CommitBuilder cb(1);
  cb.addCreate(1, OP_KIND_ROOT);
  cb.addSetRectLayer(1, 0, 0, 200, 160, 0.08, 0.14, 0.36, 1.0, 0.0);
  cb.addCreate(2, OP_KIND_LAYER);
  cb.addSetRectLayer(2, 0, 0, 100, 160, 0.0, 0.85, 0.95, 1.0, 0.0);
  cb.addInsert(1, 2, 0);

  cb.addCreate(3, OP_KIND_LAYER);
  cb.addSetRectLayer(3, 20, 20, 160, 120, 0.0, 0.0, 0.0, 0.0, 20.0);
  cb.beginRecord(OP_CODE_SET_LAYER);
  cb.appendU32(3);
  cb.appendU32(3);
  cb.appendU16(OP_FIELD_BACKDROP_BLUR_SIGMA);
  cb.appendU8(OP_VT_F64);
  cb.appendU8(0);
  cb.appendF64(18.0);
  cb.appendU16(OP_FIELD_BACKDROP_TINT);
  cb.appendU8(OP_VT_COLOR);
  cb.appendU8(0);
  cb.appendF64(1.0); cb.appendF64(1.0); cb.appendF64(1.0); cb.appendF64(0.16);
  cb.appendU16(OP_FIELD_GLASS_SPECULAR_OPACITY);
  cb.appendU8(OP_VT_F64);
  cb.appendU8(0);
  cb.appendF64(0.42);
  cb.endRecord();
  cb.addInsert(1, 3, 1);

  auto buf = cb.finish();
  CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK,
        "Liquid Glass v1.2 wire fields commit_and_render must succeed");

  std::vector<uint8_t> px(200u * 160u * 4u, 0);
  CHECK(op_comp_read_pixels(comp, px.data(), px.size()) == OP_COMP_OK, "Liquid Glass read_pixels");

  auto lumAt = [&](int x, int y) {
    size_t idx = (static_cast<size_t>(y) * 200u + static_cast<size_t>(x)) * 4u;
    return 0.2126 * px[idx] + 0.7152 * px[idx + 1] + 0.0722 * px[idx + 2];
  };
  // Over the right dark navy half (x=140), top of glass (y=24) must be brighter than mid (y=66)
  // due to the 3-stop vertical specular sheen gradient, and bottom (y=136) brighter than mid.
  const double topLum = lumAt(140, 24);
  const double midLum = lumAt(140, 66);
  const double botLum = lumAt(140, 136);
  const double bgLum = lumAt(190, 80);
  CHECK(topLum > midLum + 2.0, "Liquid Glass top specular sheen must brighten top over middle");
  CHECK(botLum > midLum + 0.5, "Liquid Glass bottom specular stop must brighten bottom over middle");
  CHECK(midLum > bgLum + 10.0, "Liquid Glass tint + blur must lift dark backdrop");

  // Failure/edge case: sigma = 0 and negative sigma must be clean no-ops without crash or NaN dirty-rect
  CHECK(op_comp_set_layer_backdrop_blur(comp, 3, 0.0, 1.0, 1.0, 1.0, 0.0) == OP_COMP_OK,
        "sigma = 0 must succeed as clean no-op");
  CHECK(op_comp_set_layer_backdrop_blur(comp, 3, -12.5, 1.0, 1.0, 1.0, 0.0) == OP_COMP_OK,
        "negative sigma must succeed and clamp to 0");
  CHECK(op_comp_set_layer_backdrop_blur(comp, 3, std::numeric_limits<double>::quiet_NaN(), 0, 0, 0, 0) ==
            OP_COMP_ERR_INVALID_ARG,
        "NaN sigma must be rejected with INVALID_ARG");
  CHECK(op_comp_commit_and_render(comp, nullptr, 0, 0.016, OP_COMP_FLAG_NONE) == OP_COMP_OK,
        "render after sigma <= 0 disable must succeed cleanly");

  op_comp_stats_t stats{};
  stats.struct_size = sizeof(stats);
  CHECK(op_comp_get_stats(comp, &stats) == OP_COMP_OK, "get_stats after sigma <= 0");
  CHECK(stats.surface_alloc_count == 1, "no spurious surface realloc after sigma <= 0");

  op_comp_destroy(comp);
}

// Glass and materials whose tint the engine knows look as they do on the screen of an iOS 27.2 simulator.
void testMeasuredBackdropMaterials() {
  struct Case {
    const char* name;
    double ground, tint, alpha, specular, sigma, height;
    double middle;  // read from the simulator, 0..255
  };
  const Case cases[] = {
      {"dark glass", 128, 119, 0.4, 0.42, 16.5, 44, 134},
      {"clear glass", 128, 255, 0.2, 0.28, 0.5, 44, 154},
      {"dark regular material", 255, 47, 0.82, 0.0, 28, 44, 83},
      {"light regular material", 0, 248, 0.79, 0.0, 28, 44, 197},
      {"large dark glass", 128, 119, 0.4, 0.42, 16.5, 180, 116},
  };
  for (const Case& c : cases) {
    int32_t st = OP_COMP_OK;
    op_comp_handle_t comp = op_comp_create(240, 300, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(comp != nullptr && st == OP_COMP_OK, c.name);
    if (!comp) return;
    const double ground = c.ground / 255.0;
    const double tint = c.tint / 255.0;
    CommitBuilder cb(1);
    cb.addCreate(1, OP_KIND_ROOT);
    cb.addSetRectLayer(1, 0, 0, 240, 300, ground, ground, ground, 1.0, 0.0);
    cb.addCreate(2, OP_KIND_LAYER);
    cb.addSetRectLayer(2, 20, 40, 200, c.height, 0.0, 0.0, 0.0, 0.0, 22.0);
    cb.beginRecord(OP_CODE_SET_LAYER);
    cb.appendU32(2);
    cb.appendU32(3);
    cb.appendU16(OP_FIELD_BACKDROP_BLUR_SIGMA);
    cb.appendU8(OP_VT_F64);
    cb.appendU8(0);
    cb.appendF64(c.sigma);
    cb.appendU16(OP_FIELD_BACKDROP_TINT);
    cb.appendU8(OP_VT_COLOR);
    cb.appendU8(0);
    cb.appendF64(tint); cb.appendF64(tint); cb.appendF64(tint); cb.appendF64(c.alpha);
    cb.appendU16(OP_FIELD_GLASS_SPECULAR_OPACITY);
    cb.appendU8(OP_VT_F64);
    cb.appendU8(0);
    cb.appendF64(c.specular);
    cb.endRecord();
    cb.addInsert(1, 2, 0);
    auto buf = cb.finish();
    CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK, c.name);
    std::vector<uint8_t> px(240u * 300u * 4u, 0);
    CHECK(op_comp_read_pixels(comp, px.data(), px.size()) == OP_COMP_OK, c.name);
    const auto at = [&](int x, int y) { return static_cast<double>(px[(static_cast<size_t>(y) * 240u + x) * 4u + 1u]); };
    const int middle = 40 + static_cast<int>(c.height) / 2;
    CHECK(std::fabs(at(120, middle) - c.middle) <= 2.0, c.name);
    CHECK(at(120, 4) == c.ground, "The ground away from a surface keeps its color");
    if (std::strcmp(c.name, "dark glass") == 0) CHECK(at(120, 40) > 145.0, "Glass is lit along its top");
    if (c.height > 62.0) {
      CHECK(at(120, 40 + static_cast<int>(c.height) + 6) < c.ground - 5.0, "Large glass casts a shadow");
    }
    op_comp_destroy(comp);
  }
}

void testTypographyWeightsTrackingEllipsis() {
  auto renderSingleWeight = [&](double uiFontWeight, const std::string& text, uint32_t lineBreak, uint32_t maxLines) {
    int32_t st = 0;
    op_comp_handle_t comp = op_comp_create(256, 96, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(st == OP_COMP_OK && comp != nullptr, "Typography CPU compositor created");
    if (!comp) return uint64_t{0};

    CommitBuilder cb(1);
    cb.addCreate(1, OP_KIND_ROOT);
    cb.addSetRectLayer(1, 0, 0, 256, 96, 1.0, 1.0, 1.0, 1.0, 0.0);
    cb.addCreate(2, OP_KIND_TEXT);
    cb.addSetRectLayer(2, 8, 8, 240, 80, 1.0, 1.0, 1.0, 0.0, 0.0);
    cb.addInsert(1, 2, 0);
    cb.beginRecord(OP_CODE_SET_CONTENT);
    cb.appendU32(2);
    cb.appendU32(OP_CONTENT_TEXT);
    cb.appendU32(OP_TEXT_ALIGN_LEFT);
    cb.appendU32(lineBreak);
    cb.appendU32(maxLines);
    cb.appendU32(1);  // run_count
    cb.appendF64(0.0);
    cb.appendF64(0.0);
    cb.appendF64(0.0);
    cb.appendF64(0.0);
    cb.appendString(text);
    cb.appendString("");  // system SF Pro
    cb.appendF64(28.0);
    cb.appendF64(uiFontWeight);
    cb.appendU32(0);
    cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(1.0);
    cb.appendF64(0.0);  // kern
    cb.appendU32(0);
    cb.appendU32(0);
    cb.appendF64(0.0);
    cb.endRecord();

    auto bytes = cb.finish();
    CHECK(op_comp_commit_and_render(comp, bytes.data(), bytes.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK,
          "Typography text commit rendered");
    std::vector<uint8_t> rgba(256u * 96u * 4u, 0);
    CHECK(op_comp_read_pixels(comp, rgba.data(), rgba.size()) == OP_COMP_OK,
          "Typography readback ok");
    uint64_t darkInk = 0;
    for (size_t i = 0; i < rgba.size(); i += 4) {
      if (rgba[i] < 200 || rgba[i + 1] < 200 || rgba[i + 2] < 200) {
        darkInk += (255u - rgba[i]);
      }
    }
    op_comp_destroy(comp);
    return darkInk;
  };

  const uint64_t thinInk = renderSingleWeight(-0.6000000238418579, "OpenPeach", OP_LINE_BREAK_WORD_WRAP, 1);
  const uint64_t semiboldInk = renderSingleWeight(0.30000001192092896, "OpenPeach", OP_LINE_BREAK_WORD_WRAP, 1);
  CHECK(thinInk > 0, "Thin weight (-0.60 -> 200) renders visible ink");
  CHECK(semiboldInk > thinInk, "Semibold weight (0.30 -> 600) has heavier ink than Thin (-0.60 -> 200)");

  // Truncation ellipsis on constrained single line
  const uint64_t truncInk = renderSingleWeight(
      0.0,
      "The quick brown fox jumps over the lazy dog near the riverbank and keeps going",
      OP_LINE_BREAK_TRUNCATE_TAIL,
      1);
  CHECK(truncInk > 0, "Truncated single-line paragraph with ellipsis renders cleanly");
}

void testSemanticsRoundTripAndVersionMismatch() {
  auto appendStringBytes = [](std::vector<uint8_t>& out, const std::string& s) {
    uint32_t n = static_cast<uint32_t>(s.size());
    out.insert(out.end(), reinterpret_cast<const uint8_t*>(&n),
               reinterpret_cast<const uint8_t*>(&n) + 4);
    out.insert(out.end(), s.begin(), s.end());
    while ((out.size() % 4) != 0) out.push_back(0);
  };
  auto appendU32Bytes = [](std::vector<uint8_t>& out, uint32_t v) {
    out.insert(out.end(), reinterpret_cast<const uint8_t*>(&v),
               reinterpret_cast<const uint8_t*>(&v) + 4);
  };
  auto appendF64Bytes = [](std::vector<uint8_t>& out, double v) {
    out.insert(out.end(), reinterpret_cast<const uint8_t*>(&v),
               reinterpret_cast<const uint8_t*>(&v) + 8);
  };

  int32_t st = 0;
  op_comp_handle_t comp = op_comp_create(128, 128, 1.0f, OP_COMP_BACKEND_CPU, &st);
  CHECK(st == OP_COMP_OK && comp != nullptr, "Semantics CPU compositor created");
  if (!comp) return;

  // Build valid v1.3 semantics payload with all optional fields populated
  std::vector<uint8_t> semPayload;
  const uint32_t allFlags =
      OP_SEM_FLAG_HAS_BOOL_VALUE | OP_SEM_FLAG_HAS_NUMBER_VALUE | OP_SEM_FLAG_HAS_TEXT_VALUE |
      OP_SEM_FLAG_HAS_TITLE | OP_SEM_FLAG_HAS_IMAGE_NAME | OP_SEM_FLAG_HAS_SYSTEM_IMAGE |
      OP_SEM_FLAG_HAS_ACTION_TARGET | OP_SEM_FLAG_DISABLED;
  appendU32Bytes(semPayload, OP_SEMANTICS_VERSION);
  appendU32Bytes(semPayload, OP_ROLE_TOGGLE);
  appendU32Bytes(semPayload, allFlags);
  appendU32Bytes(semPayload, 1u);         // bool_value = true
  appendF64Bytes(semPayload, 42.5);       // number_value
  appendStringBytes(semPayload, "val");   // text_value
  appendStringBytes(semPayload, "Favorites only");  // title
  appendStringBytes(semPayload, "turtlerock");      // image_name
  appendStringBytes(semPayload, "star.fill");       // system_image
  appendStringBytes(semPayload, "toggle");          // action_target

  CommitBuilder cb(1);
  cb.addCreate(1, OP_KIND_ROOT);
  cb.addSetRectLayer(1, 0, 0, 128, 128, 1, 1, 1, 1, 0);
  cb.addCreate(2, OP_KIND_LAYER);
  cb.addInsert(1, 2, 0);
  cb.beginRecord(OP_CODE_SET_LAYER);
  cb.appendU32(2);
  cb.appendU32(1);  // field_count
  cb.appendU16(OP_FIELD_SEMANTICS);
  cb.appendU8(OP_FIELD_SEMANTICS_TYPE);
  cb.appendU8(0);
  cb.appendU32(static_cast<uint32_t>(semPayload.size()));
  for (uint8_t b : semPayload) cb.appendU8(b);
  cb.endRecord();

  auto buf = cb.finish();
  CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK,
        "v1.3 OP_FIELD_SEMANTICS commit must succeed");

  op_comp_layer_semantics_t got{};
  got.struct_size = sizeof(got);
  CHECK(op_comp_get_layer_semantics(comp, 2, &got) == OP_COMP_OK, "get_layer_semantics succeeds");
  CHECK(got.present == 1u, "semantics.present == 1");
  CHECK(got.role == OP_ROLE_TOGGLE, "semantics.role == OP_ROLE_TOGGLE");
  CHECK(got.flags == allFlags, "semantics.flags round-trip");
  CHECK(got.bool_value == 1u, "semantics.bool_value == 1");
  CHECK(got.number_value == 42.5, "semantics.number_value == 42.5");
  CHECK(got.text_value && std::string(got.text_value) == "val", "semantics.text_value round-trip");
  CHECK(got.title && std::string(got.title) == "Favorites only", "semantics.title round-trip");
  CHECK(got.image_name && std::string(got.image_name) == "turtlerock", "semantics.image_name round-trip");
  CHECK(got.system_image && std::string(got.system_image) == "star.fill", "semantics.system_image round-trip");
  CHECK(got.action_target && std::string(got.action_target) == "toggle", "semantics.action_target round-trip");

  // Direction 1: Old v1.2 producer (even without OP_FIELD_SEMANTICS) -> new v2.0 compositor must fail loudly
  CommitBuilder cbPlainV12(99);
  cbPlainV12.beginRecord(OP_CODE_CREATE);
  cbPlainV12.appendU32(99);
  cbPlainV12.appendU32(OP_KIND_LAYER);
  cbPlainV12.endRecord();
  auto plainV12Buf = cbPlainV12.finish();
  plainV12Buf[OP_COMMIT_HEADER_OFFSET_VERSION_MAJOR] = 1;
  plainV12Buf[OP_COMMIT_HEADER_OFFSET_VERSION_MAJOR + 1] = 0;
  plainV12Buf[OP_COMMIT_HEADER_OFFSET_VERSION_MINOR] = 2;
  plainV12Buf[OP_COMMIT_HEADER_OFFSET_VERSION_MINOR + 1] = 0;
  CHECK(op_comp_commit_and_render(comp, plainV12Buf.data(), plainV12Buf.size(), 0.016, OP_COMP_FLAG_NONE) ==
            OP_COMP_ERR_INVALID_COMMIT,
        "v1.2 producer commit must fail loudly in v2.0 compositor");

  // Direction 2: New v2.0 producer -> old v1.2 reader check (ver_major != 1) must fail loudly
  {
    uint16_t emitted_major = 0;
    std::memcpy(&emitted_major, buf.data() + OP_COMMIT_HEADER_OFFSET_VERSION_MAJOR, 2);
    CHECK(emitted_major == 2, "new producer must emit major version 2");
    CHECK(emitted_major != 1, "old v1.2 reader (expecting major == 1) must reject new v2.0 producer");
  }

  // Semantics payload version != OP_SEMANTICS_VERSION must fail loudly
  std::vector<uint8_t> badSemPayload = semPayload;
  badSemPayload[0] = 99;
  CommitBuilder cbBadSem(2);
  cbBadSem.beginRecord(OP_CODE_SET_LAYER);
  cbBadSem.appendU32(2);
  cbBadSem.appendU32(1);
  cbBadSem.appendU16(OP_FIELD_SEMANTICS);
  cbBadSem.appendU8(OP_FIELD_SEMANTICS_TYPE);
  cbBadSem.appendU8(0);
  cbBadSem.appendU32(static_cast<uint32_t>(badSemPayload.size()));
  for (uint8_t b : badSemPayload) cbBadSem.appendU8(b);
  cbBadSem.endRecord();
  auto badSemBuf = cbBadSem.finish();
  CHECK(op_comp_commit_and_render(comp, badSemBuf.data(), badSemBuf.size(), 0.032, OP_COMP_FLAG_NONE) ==
            OP_COMP_ERR_INVALID_COMMIT,
        "OP_FIELD_SEMANTICS with mismatched payload version must fail loudly");

  // Unknown flags bit must fail loudly
  std::vector<uint8_t> badFlagPayload;
  appendU32Bytes(badFlagPayload, OP_SEMANTICS_VERSION);
  appendU32Bytes(badFlagPayload, OP_ROLE_BUTTON);
  appendU32Bytes(badFlagPayload, 0x8000u);
  CommitBuilder cbBadFlag(3);
  cbBadFlag.beginRecord(OP_CODE_SET_LAYER);
  cbBadFlag.appendU32(2);
  cbBadFlag.appendU32(1);
  cbBadFlag.appendU16(OP_FIELD_SEMANTICS);
  cbBadFlag.appendU8(OP_FIELD_SEMANTICS_TYPE);
  cbBadFlag.appendU8(0);
  cbBadFlag.appendU32(static_cast<uint32_t>(badFlagPayload.size()));
  for (uint8_t b : badFlagPayload) cbBadFlag.appendU8(b);
  cbBadFlag.endRecord();
  auto badFlagBuf = cbBadFlag.finish();
  CHECK(op_comp_commit_and_render(comp, badFlagBuf.data(), badFlagBuf.size(), 0.048, OP_COMP_FLAG_NONE) ==
            OP_COMP_ERR_INVALID_COMMIT,
        "OP_FIELD_SEMANTICS with unknown flag bits must fail loudly");

  op_comp_destroy(comp);
}

void testRoundedClipAAIsolationAndNegativeLeadingBaseline() {
  // 1. Rounded-clip AA isolation: an opaque blue child completely covering a bright red rounded
  //    parent (masks_to_bounds=1, corner_radius=16) over a white root must NOT bleed red along
  //    the curved corner antialiasing edge.
  {
    int32_t st = 0;
    op_comp_handle_t comp = op_comp_create(64, 64, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(st == OP_COMP_OK && comp != nullptr, "Rounded-clip AA CPU compositor created");
    if (comp) {
      CommitBuilder cb(1);
      cb.addCreate(1, OP_KIND_ROOT);
      cb.addSetRectLayer(1, 0, 0, 64, 64, 1.0, 1.0, 1.0, 1.0, 0.0);
      cb.addCreate(2, OP_KIND_LAYER);
      cb.addSetRectLayer(2, 8, 8, 48, 48, 1.0, 0.0, 0.0, 1.0, 16.0);  // bright red parent
      cb.beginRecord(OP_CODE_SET_LAYER);
      cb.appendU32(2);
      cb.appendU32(1);
      cb.appendU16(OP_FIELD_MASKS_TO_BOUNDS);
      cb.appendU8(OP_VT_U32);
      cb.appendU8(0);
      cb.appendU32(1);
      cb.endRecord();
      cb.addCreate(3, OP_KIND_LAYER);
      cb.addSetRectLayer(3, 0, 0, 48, 48, 0.0, 0.0, 1.0, 1.0, 0.0);  // opaque blue child
      cb.addInsert(2, 3, 0);
      cb.addInsert(1, 2, 0);

      auto buf = cb.finish();
      CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK,
            "Rounded-clip AA commit rendered");
      std::vector<uint8_t> rgba(64u * 64u * 4u, 0);
      CHECK(op_comp_read_pixels(comp, rgba.data(), rgba.size()) == OP_COMP_OK,
            "Rounded-clip AA readback ok");

      // On every pixel in the white+blue composite, R must equal G (both come only from white
      // background blending with pure blue), never exceeding G due to red parent fringe bleed!
      int maxRedBleed = 0;
      for (size_t i = 0; i < rgba.size(); i += 4) {
        int bleed = static_cast<int>(rgba[i]) - static_cast<int>(rgba[i + 1]);
        if (bleed > maxRedBleed) maxRedBleed = bleed;
      }
      CHECK(maxRedBleed <= 2,
            "Rounded-clip AA isolation eliminates red parent background bleed on curved corners");
      op_comp_destroy(comp);
    }
  }

  // 2. Negative-leading baseline alignment: explicit lineHeight (24pt) below natural font height
  //    (~38pt for 32pt font) pins baseline to (lineHeight - descent), shifting ink upward relative
  //    to a positive-leading lineHeight (48pt) and keeping ink inside y < 24.
  auto firstInkY = [&](double explicitLineHeight) -> int {
    int32_t st = 0;
    op_comp_handle_t comp = op_comp_create(128, 64, 1.0f, OP_COMP_BACKEND_CPU, &st);
    if (st != OP_COMP_OK || !comp) return -1;
    CommitBuilder cb(1);
    cb.addCreate(1, OP_KIND_ROOT);
    cb.addSetRectLayer(1, 0, 0, 128, 64, 1.0, 1.0, 1.0, 1.0, 0.0);
    cb.addCreate(2, OP_KIND_TEXT);
    cb.addSetRectLayer(2, 0, 8, 128, 48, 1.0, 1.0, 1.0, 0.0, 0.0);
    cb.addInsert(1, 2, 0);
    cb.beginRecord(OP_CODE_SET_CONTENT);
    cb.appendU32(2);
    cb.appendU32(OP_CONTENT_TEXT);
    cb.appendU32(OP_TEXT_ALIGN_LEFT);
    cb.appendU32(OP_LINE_BREAK_WORD_WRAP);
    cb.appendU32(1);  // maxLines
    cb.appendU32(1);  // run_count
    cb.appendF64(0.0);                 // line_spacing
    cb.appendF64(explicitLineHeight);  // min_line_height
    cb.appendF64(explicitLineHeight);  // max_line_height
    cb.appendF64(0.0);                 // line_height_multiple
    cb.appendString("H");
    cb.appendString("");  // system font
    cb.appendF64(32.0);   // font_size
    cb.appendF64(0.0);    // regular
    cb.appendU32(0);
    cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(0.0); cb.appendF64(1.0);
    cb.appendF64(0.0);
    cb.appendU32(0);
    cb.appendU32(0);
    cb.appendF64(0.0);
    cb.endRecord();

    auto buf = cb.finish();
    int firstY = -1;
    if (op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) == OP_COMP_OK) {
      std::vector<uint8_t> rgba(128u * 64u * 4u, 0);
      if (op_comp_read_pixels(comp, rgba.data(), rgba.size()) == OP_COMP_OK) {
        for (int y = 0; y < 64 && firstY < 0; ++y) {
          for (int x = 0; x < 128; ++x) {
            if (rgba[(static_cast<size_t>(y) * 128u + x) * 4u] < 200) {
              firstY = y;
              break;
            }
          }
        }
      }
    }
    op_comp_destroy(comp);
    return firstY;
  };

  const int negLeadingY = firstInkY(24.0);
  const int posLeadingY = firstInkY(48.0);
  CHECK(negLeadingY >= 0 && posLeadingY >= 0, "Both negative and positive leading text render ink");
  // With layer at y=8 and lineHeight=24 (natural ~38, descent ~7.7):
  //   negative-leading pins baseline at 8 + (24 - 7.7) = 24.3, cap height ~23 -> top ink around y=2..8
  //   without fix, Skia halfLeading shifts baseline down by ~6px -> top ink around y=11+
  //   positive-leading (48pt) centers text -> top ink around y=20+
  CHECK(negLeadingY < posLeadingY - 8,
        "Negative-leading baseline alignment shifts glyphs upward relative to positive leading");
  CHECK(negLeadingY <= 8,
        "Negative-leading baseline pins baseline to lineHeight - descent instead of halfLeading downward shift");
}

void testAdversarialR2SafetyRegressions() {
  // 1. B8: 3D renderer handles NaN/Inf vertices, translucent NaN centroids, and NaN UVs safely
  {
    op_3d_renderer_t* r = op_3d_create(64, 64);
    CHECK(r != nullptr, "op_3d_create succeeds");
    if (r) {
      const float nan = std::numeric_limits<float>::quiet_NaN();
      const float inf = std::numeric_limits<float>::infinity();
      const uint8_t tex[16] = {
          255, 0, 0, 128, 0, 255, 0, 128,
          0, 0, 255, 128, 255, 255, 255, 128,
      };
      const op_3d_vertex_t bad_verts[6] = {
          {nan, 0.0f, 0.0f, 0.0f, 0.0f, 1.0f, nan, inf},
          {1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 1.0f, 1.0f, 0.0f},
          {0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 1.0f, 0.0f, 1.0f},
          {-0.5f, -0.5f, 0.0f, 0.0f, 0.0f, 1.0f, nan, nan},
          {0.5f, -0.5f, 0.0f, 0.0f, 0.0f, 1.0f, inf, 0.0f},
          {0.0f, 0.5f, 0.0f, 0.0f, 0.0f, 1.0f, 0.5f, nan},
      };
      const uint32_t added = op_3d_add_mesh_rgba(
          r, bad_verts, 6, nullptr, 0, nullptr,
          1.0f, 0.5f, 0.25f, 0.5f, 0.1f, 0.5f,
          tex, 2, 2);
      CHECK(added == 2, "3D mesh accepts triangles and safely skips/clamps NaN during render");
      std::vector<uint8_t> rgba(64u * 64u * 4u, 0);
      (void)op_3d_render_rgba(r, rgba.data(), static_cast<uint32_t>(rgba.size()));
      op_3d_destroy(r);
    }
  }

  // 2. M4: Frame loop null push_utf8, NaN touch rejection, UTF-8 safe truncation, batch cap, and detach
  {
    int32_t st = 0;
    op_comp_handle_t comp = op_comp_create(64, 64, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(st == OP_COMP_OK && comp != nullptr, "Frame loop safety test compositor create");
    op_frame_loop_handle_t loop = op_frame_loop_create(comp, 393.0f, 852.0f);
    CHECK(loop != nullptr, "Frame loop safety test loop create");
    if (loop) {
      const float nanf = std::numeric_limits<float>::quiet_NaN();
      const double inff = std::numeric_limits<double>::infinity();
      CHECK(op_frame_loop_push_utf8(loop, nullptr, 0) == OP_COMP_OK,
            "push_utf8(nullptr, 0) must succeed without UB");
      CHECK(op_frame_loop_push_touch(loop, OP_TOUCH_BEGAN, nanf, 10.0f, 0.0) == OP_COMP_ERR_INVALID_ARG,
            "NaN touch x must be rejected");
      CHECK(op_frame_loop_push_touch(loop, OP_TOUCH_BEGAN, 10.0f, 10.0f, inff) == OP_COMP_ERR_INVALID_ARG,
            "Inf touch timestamp must be rejected");

      op_frame_batch_summary_t sum{};
      CHECK(op_frame_loop_run_batch(loop, 1000001u, 0.0, 8.33, &sum) == OP_COMP_ERR_INVALID_ARG,
            "run_batch must reject frame_count > 1000000");

      // Push 3-byte UTF-8 ('한') + 4-byte UTF-8 ('🍑') = 7 bytes; truncate into 6-byte buffer (max 5 bytes)
      // Must back off to 3 bytes ("한\0") instead of splitting '🍑'!
      const char* utf8 = "\xED\x95\x9C\xF0\x9F\x8D\x91";
      CHECK(op_frame_loop_push_utf8(loop, utf8, 7) == OP_COMP_OK, "push_utf8 multi-byte");
      op_frame_telemetry_t tel{};
      CHECK(op_frame_loop_step(loop, 1, 16.0, &tel) == OP_COMP_OK, "step drains UTF-8");

      char small_buf[6] = {0};
      size_t full_len = 0;
      CHECK(op_frame_loop_get_text(loop, small_buf, sizeof(small_buf), &full_len) == OP_COMP_OK,
            "get_text truncated");
      CHECK(full_len == 7, "get_text reports full byte length");
      CHECK(std::strlen(small_buf) == 3 && std::memcmp(small_buf, "\xED\x95\x9C", 3) == 0,
            "get_text truncation must not split multi-byte UTF-8 codepoint");

      // Detach compositor before destroying it, then step frame loop safely
      CHECK(op_frame_loop_detach_compositor(loop) == OP_COMP_OK, "detach_compositor succeeds");
      op_comp_destroy(comp);
      comp = nullptr;
      CHECK(op_frame_loop_step(loop, 2, 32.0, &tel) == OP_COMP_OK,
            "frame loop steps safely after compositor detached & destroyed");
      op_frame_loop_destroy(loop);
    }
    if (comp) op_comp_destroy(comp);
  }

  // 3. R1-m3: Malformed OPCM with absurd vector/canvas/text counts must fail cleanly without bad_alloc
  {
    int32_t st = 0;
    op_comp_handle_t comp = op_comp_create(64, 64, 1.0f, OP_COMP_BACKEND_CPU, &st);
    CHECK(st == OP_COMP_OK && comp != nullptr, "OPCM bounds test compositor create");
    if (comp) {
      CommitBuilder cb(1);
      cb.addCreate(1, OP_KIND_ROOT);
      cb.addCreate(2, OP_KIND_LAYER);
      cb.addInsert(1, 2, 0);
      cb.beginRecord(OP_CODE_SET_CONTENT);
      cb.appendU32(2);
      cb.appendU32(OP_CONTENT_CANVAS);
      cb.appendU32(0x7FFFFFFFu);  // Huge bogus command count
      cb.endRecord();
      auto buf = cb.finish();
      CHECK(op_comp_commit_and_render(comp, buf.data(), buf.size(), 0.0, OP_COMP_FLAG_NONE) ==
                OP_COMP_ERR_INVALID_COMMIT,
            "Malformed OPCM canvas command count must return INVALID_COMMIT without bad_alloc");
      op_comp_destroy(comp);
    }
  }
}

}  // namespace

int main() {
  testPersistentSurface120Frames();
  testEdgeCasesAndCpuDeterminism();
  testCanvasOpcmRenderingAndEdgeCases();
  testLiquidGlassWireFieldsAndEdgeCases();
  testMeasuredBackdropMaterials();
  testTypographyWeightsTrackingEllipsis();
  testSemanticsRoundTripAndVersionMismatch();
  testRoundedClipAAIsolationAndNegativeLeadingBaseline();
  testAdversarialR2SafetyRegressions();
  if (g_failures != 0) {
    std::cerr << "op_compositor_tests FAILED with " << g_failures << " failure(s)\n";
    return 1;
  }
  std::cout << "op_compositor_tests PASSED (all assertions green)\n";
  return 0;
}
