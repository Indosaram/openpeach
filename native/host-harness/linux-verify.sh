#!/bin/sh
# Linux verification for the OpenPeach native-host harness.
# Runs INSIDE a Blaxel sandbox (Alpine x86_64 base image, ~3.2G disk) at /work
# with the repo subset uploaded by the caller. Clones Skia at the pinned
# commit, fetches only the externals Skia needs as shallow clones (git-sync-deps
# pulls dawn/angle2/glslang and overflows the sandbox disk), builds with
# skia_use_egl, rebuilds the compositor with OP_COMP_HAS_EGL on Mesa
# llvmpipe/surfaceless EGL, then runs ctest and the linux host frame-loop
# batch on the EGL backend.
set -eu

SKIA_COMMIT=e2e66233743d048dc880203b6598fd34d94d9765
SKIA_SRC=/opt/skia-src
WORK=/work
OUT=/work/out
mkdir -p "$OUT"

apk add --no-cache gcompat libc6-compat font-noto fontconfig-dev freetype-dev mesa-dev mesa-dri-gallium build-base cmake ninja python3 git >/dev/null

clone_at() {
  url="$1"; commit="$2"; dest="$3"
  if [ ! -d "$dest" ]; then
    git clone --filter=blob:none --no-checkout "$url" "$dest"
    (cd "$dest" && git fetch --depth 1 origin "$commit" && git checkout -q "$commit" && rm -rf .git)
  fi
}

echo "== skia fetch =="
clone_at https://github.com/google/skia "$SKIA_COMMIT" "$SKIA_SRC"

echo "== minimal externals (shallow, no .git) =="
EXT="$SKIA_SRC/third_party/externals"
mkdir -p "$EXT"
clone_at https://chromium.googlesource.com/external/github.com/harfbuzz/harfbuzz.git 9cb1fee51069b206effb4736e443b038d230789d "$EXT/harfbuzz"
clone_at https://chromium.googlesource.com/chromium/src/third_party/freetype2.git d68990db70d9066096c2a6af805af631a6af9ab2 "$EXT/freetype"
clone_at https://chromium.googlesource.com/external/github.com/libexpat/libexpat.git 6154446fccefbf3ca644894f598969113b0c7bcd "$EXT/expat"
clone_at https://chromium.googlesource.com/chromium/deps/icu.git 364118a1d9da24bb5b770ac3d762ac144d6da5a4 "$EXT/icu"
clone_at https://skia.googlesource.com/third_party/libpng.git 49363adcfaf098748d7a4c8c624ad8c45a8c3a86 "$EXT/libpng"
clone_at https://chromium.googlesource.com/external/github.com/google/brotli.git 36533a866ed1ca4b75cf049f4521e4ec5fe24727 "$EXT/brotli" || true
clone_at https://chromium.googlesource.com/external/github.com/google/wuffs-mirror-release-c.git e3f919ccfe3ef542cfc983a6a702011fb416b796 "$EXT/wuffs" || true

echo "== gn =="
(cd "$SKIA_SRC" && bin/fetch-gn >/dev/null 2>&1 || true)
df -h / | tail -1

echo "== skia gn/ninja (EGL, musl default C++11 ABI, no RTTI) =="
cd "$SKIA_SRC"
bin/gn gen out/Release-linux-x64 --args='
is_official_build=true
is_debug=false
skia_use_egl=true
skia_use_gl=true
skia_use_vulkan=false
skia_use_metal=false
skia_use_dawn=false
skia_use_angle=false
skia_use_direct3d=false
skia_use_fontconfig=true
skia_use_freetype=true
skia_use_system_freetype2=true
skia_use_icu=true
skia_use_harfbuzz=true
skia_use_system_harfbuzz=false
skia_enable_paragraph=true
skia_enable_skunicode=true
skia_use_libpng_decode=true
skia_use_libpng_encode=true
skia_use_libjpeg_turbo_decode=false
skia_use_libjpeg_turbo_encode=false
skia_use_libwebp_decode=false
skia_use_libwebp_encode=false
skia_use_expat=false
skia_use_piex=false
skia_use_dng_sdk=false
skia_use_libheif=false
skia_use_avif_codec=false
skia_use_pdf=false
skia_use_svg=false
skia_use_wuffs=false
skia_enable_skottie=false
skia_enable_svg=false
skia_enable_pdf=false
skia_use_xps=false
extra_cflags=["-fno-rtti","-I/opt/skia-src/third_party/externals/icu/source/common","-I/opt/skia-src/third_party/externals/icu/source/i18n","-I/opt/skia-src/third_party/externals/libpng","-I/opt/skia-src/third_party/libpng"]
'
ninja -C out/Release-linux-x64 -j"$(nproc)" skia skparagraph skshaper skunicode_core skunicode_icu harfbuzz

echo "== icu (common+i18n static, PIC, RTTI, default _74 suffix) =="
# Skia's skunicode_icu links ICU with the default symbol version suffix (_74),
# but Skia's build does not ship a prebuilt libicu.a for this toolchain, so we
# compile the subset ourselves (RTTI on: several ICU TUs use dynamic_cast/typeid).
sh "$WORK/native/host-harness/icumake.sh"
DAT=$(ls "$SKIA_SRC"/third_party/externals/icu/*/icudtl.dat 2>/dev/null | head -1)
cd /tmp
printf '    .section .rodata\n    .global icudt74_dat\n    .align 16\nicudt74_dat:\n    .incbin "%s"\n' "$DAT" > icudt.S
gcc -c icudt.S -o icudt.o
ar rcs "$SKIA_SRC/out/Release-linux-x64/libicu.a" /tmp/icuobj/*.o icudt.o

echo "EGL symbol check:"
nm -g --defined-only -C out/Release-linux-x64/libskia.a | grep -c 'GrGLInterfaces::MakeEGL(' || true

echo "== compositor build =="
rm -rf "$WORK/native/compositor/build"
cmake -S "$WORK/native/compositor" -B "$WORK/native/compositor/build" \
  -DCMAKE_BUILD_TYPE=Release -DSKIA_DIR="$SKIA_SRC"
cmake --build "$WORK/native/compositor/build" -j"$(nproc)"

echo "== ctest =="
cd "$WORK/native/compositor/build"
ctest --output-on-failure

echo "== linux host build + EGL frame-loop batch =="
rm -rf "$WORK/native/host-harness/build"
cmake -S "$WORK/native/host-harness" -B "$WORK/native/host-harness/build" -DCMAKE_BUILD_TYPE=Release -DSKIA_DIR="$SKIA_SRC"
cmake --build "$WORK/native/host-harness/build" -j"$(nproc)"
export EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe
"$WORK/native/host-harness/build/op_make_scene" /tmp/scene.opcm
echo "-- egl backend --"
OPENPEACH_COMPOSITOR_BACKEND=egl "$WORK/native/host-harness/build/openpeach_linux_host" --frames 240 --verify-zero-ts --scene /tmp/scene.opcm --png "$OUT/linux-scene-egl.png" --jsonl "$OUT/linux-frames.jsonl" | tee "$OUT/linux-host-egl.json"
echo "-- auto backend --"
"$WORK/native/host-harness/build/openpeach_linux_host" --frames 240 | tee "$OUT/linux-host-auto.json"

echo "== vulkan capability probe =="
"$WORK/native/host-harness/build/openpeach_linux_host" --frames 8 --vulkan 2>&1 | tail -2 | tee "$OUT/linux-host-vulkan.txt" || true

echo "$SKIA_COMMIT" | tee "$OUT/skia-commit.txt"
echo "DONE"
