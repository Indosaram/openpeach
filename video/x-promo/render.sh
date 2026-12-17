#!/usr/bin/env bash
# Render the OpenPeach X (Twitter) promo: 1080x1350, 30 fps, H.264 + silent AAC.
# Usage: bash video/x-promo/render.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
OUT="$HERE/out"
HF="${HYPERFRAMES:-$(command -v hyperframes || echo "npx --yes hyperframes@0.8.212")}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/openpeach-x-promo.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# The brand mark always comes from the canonical brand asset.
cp "$REPO/docs/assets/brand/openpeach-mark.svg" "$HERE/assets/openpeach-mark.svg"
mkdir -p "$OUT"

$HF render "$HERE" --quality delivery --fps 30 --quiet -o "$WORK/master.mp4"

# X upload: H.264 High, yuv420p, ~10 Mbps, 30 fps CFR, faststart, silent stereo AAC track.
# Two-pass so the average bitrate lands near the target even on flat dark frames.
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" -an \
  -c:v libx264 -preset slow -profile:v high -pix_fmt yuv420p -r 30 \
  -b:v 10M -maxrate 12M -bufsize 20M -g 60 -pass 1 -passlogfile "$WORK/x264" -f mp4 /dev/null
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" \
  -f lavfi -i anullsrc=channel_layout=stereo:sample_rate=48000 \
  -map 0:v:0 -map 1:a:0 -shortest \
  -c:v libx264 -preset slow -profile:v high -pix_fmt yuv420p -r 30 \
  -b:v 10M -maxrate 12M -bufsize 20M -g 60 -pass 2 -passlogfile "$WORK/x264" \
  -c:a aac -b:a 128k -ar 48000 -ac 2 \
  -movflags +faststart \
  "$OUT/openpeach-x-promo.mp4"

# Thumbnail: frame 0 (X shows it before autoplay).
ffmpeg -hide_banner -loglevel error -y -i "$WORK/master.mp4" -frames:v 1 -q:v 2 "$OUT/openpeach-x-promo-thumb.jpg"

ls -l "$OUT"
