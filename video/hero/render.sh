#!/usr/bin/env bash
# Re-render every OpenPeach hero deliverable into docs/assets/hero/.
# Usage: bash video/hero/render.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$REPO/docs/assets/hero"
HF="${HYPERFRAMES:-$(command -v hyperframes || echo "npx --yes hyperframes@0.8.212")}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/openpeach-hero.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
POSTER_AT="${POSTER_AT:-6.2}"

# The brand mark always comes from the canonical brand asset.
cp "$REPO/docs/assets/brand/openpeach-mark.svg" "$HERE/assets/openpeach-mark.svg"
mkdir -p "$OUT"

$HF render "$HERE" --quality delivery --fps 30 --quiet -o "$WORK/master.mp4"
$HF render "$HERE/mobile" --quality delivery --fps 30 --quiet -o "$WORK/mobile-master.mp4"

# Desktop MP4: H.264 High, yuv420p, faststart, muted.
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" -an \
  -c:v libx264 -preset slow -crf 22 -profile:v high -pix_fmt yuv420p -movflags +faststart \
  "$OUT/openpeach-hero.mp4"

# Desktop WebM: VP9 constant quality, muted.
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" -an \
  -c:v libvpx-vp9 -crf 36 -b:v 0 -row-mt 1 -deadline good -cpu-used 2 -pix_fmt yuv420p \
  "$OUT/openpeach-hero.webm"

# Mobile MP4 (1080x1350).
ffmpeg -hide_banner -loglevel error -y -i "$WORK/mobile-master.mp4" -an \
  -c:v libx264 -preset slow -crf 22 -profile:v high -pix_fmt yuv420p -movflags +faststart \
  "$OUT/openpeach-hero-mobile.mp4"

# Poster: the strongest frame, full 1920x1080.
ffmpeg -hide_banner -loglevel error -y -ss "$POSTER_AT" -i "$WORK/master.mp4" -frames:v 1 -q:v 2 \
  "$OUT/openpeach-hero-poster.jpg"

# Mobile poster: same moment, full 1080x1350.
ffmpeg -hide_banner -loglevel error -y -ss "$POSTER_AT" -i "$WORK/mobile-master.mp4" -frames:v 1 -q:v 2 \
  "$OUT/openpeach-hero-mobile-poster.jpg"

# README GIF: 960 px wide, 12 fps, shared palette, infinite loop.
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" \
  -vf "fps=12,scale=960:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle" \
  -loop 0 "$OUT/openpeach-hero-readme.gif"

ls -l "$OUT"
