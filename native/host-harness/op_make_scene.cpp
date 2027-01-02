// Generates a representative OPCM scene file for the native-host harness.
// Scene content and wire format mirror native/compositor/tests/op_compositor_test.cpp.
// Usage: op_make_scene <out.opcm> [width height]

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <vector>

#include "op_commit.h"

namespace {

class CommitBuilder {
 public:
  explicit CommitBuilder(uint64_t seq) : seq_(seq) {
    buf_.resize(OP_COMMIT_HEADER_SIZE, 0);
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
    uint32_t op_count = op_count_;
    std::memcpy(buf_.data() + 16, &op_count, 4);
    uint32_t seq32 = static_cast<uint32_t>(seq_);
    std::memcpy(buf_.data() + 20, &seq32, 4);
    return buf_;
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
    appendU32(4);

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

  void addSetTextContent(uint32_t id, const std::string& text) {
    beginRecord(OP_CODE_SET_CONTENT);
    appendU32(id);
    appendU32(OP_CONTENT_TEXT);
    appendU32(OP_TEXT_ALIGN_LEFT);
    appendU32(OP_LINE_BREAK_WORD_WRAP);
    appendU32(1);
    appendU32(1);
    appendF64(0.0);
    appendF64(0.0);
    appendF64(0.0);
    appendF64(0.0);
    appendString(text);
    appendString("");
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

 private:
  void beginRecord(uint16_t code) {
    cur_rec_start_ = buf_.size();
    appendU16(code);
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

  std::vector<uint8_t> buf_;
  size_t cur_rec_start_ = 0;
  uint32_t op_count_ = 0;
  uint64_t seq_ = 0;
};

}  // namespace

int main(int argc, char* argv[]) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: op_make_scene <out.opcm> [width height]\n");
    return 1;
  }
  const double W = argc > 3 ? std::atof(argv[2]) : 393.0;
  const double H = argc > 3 ? std::atof(argv[3]) : 852.0;

  CommitBuilder c(1);
  c.addCreate(1, OP_KIND_ROOT);
  c.addSetRectLayer(1, 0, 0, W, H, 0.10, 0.10, 0.12, 1.0, 0.0);

  c.addCreate(2, OP_KIND_LAYER);
  c.addSetRectLayer(2, 20, 40, 200, 120, 0.20, 0.50, 0.95, 1.0, 16.0);
  c.addInsert(1, 2, 0);

  c.addCreate(3, OP_KIND_TEXT);
  c.addSetRectLayer(3, 36, 70, 168, 40, 0.0, 0.0, 0.0, 0.0, 0.0);
  c.addSetTextContent(3, "OpenPeach 120Hz");
  c.addInsert(1, 3, 1);

  c.addCreate(10, OP_KIND_LAYER);
  c.addSetRectLayer(10, 0, 180, W, H - 180, 0.14, 0.14, 0.17, 1.0, 0.0);
  c.addInsert(1, 10, 2);
  for (uint32_t i = 0; i < 8; ++i) {
    const uint32_t id = 100 + i;
    c.addCreate(id, OP_KIND_LAYER);
    c.addSetRectLayer(id, 16, 16 + i * 96.0, W - 32, 80,
                      0.16 + 0.08 * (i % 3), 0.30, 0.55 - 0.04 * (i % 4), 1.0, 12.0);
    c.addInsert(10, id, i);
  }

  c.addCreate(20, OP_KIND_LAYER);
  c.addSetRectLayer(20, 0, H - 420, W, 420, 0.18, 0.18, 0.22, 1.0, 28.0);
  c.addInsert(1, 20, 3);

  auto buf = c.finish();
  std::ofstream ofs(argv[1], std::ios::binary);
  ofs.write(reinterpret_cast<const char*>(buf.data()), static_cast<std::streamsize>(buf.size()));
  if (!ofs.good()) {
    std::fprintf(stderr, "op_make_scene: failed writing %s\n", argv[1]);
    return 2;
  }
  std::printf("op_make_scene: wrote %zu bytes to %s (%.0fx%.0f)\n", buf.size(), argv[1], W, H);
  return 0;
}
