#!/usr/bin/env bash
# OpenPeach — Real Linux Headless Compositor Build & 120fps Gate Verification (Wave 6 / Task 18)
#
# Builds `libopenpeach_compositor.so`, runs native C++ `ctest`, and executes
# `packages/qa/test/real-device-120fps-gate.test.ts` on real Linux:
#   - On a Linux host / Linux CI runner (`uname -s == Linux`): runs natively.
#   - On macOS / non-Linux hosts: launches a Linux Docker container (`linux/arm64`
#     or `linux/amd64`) and executes the same pipeline inside the container.
#   - If Docker is missing or the daemon is unreachable on a non-Linux host,
#     fails closed (exit 2) with structured diagnostics (never silently falls
#     back to macOS CPU-path smoke as a substitute for Linux verification).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

HOST_OS="$(uname -s)"
HOST_ARCH="$(uname -m)"
DEFAULT_PLATFORM="linux/arm64"
if [[ "${HOST_ARCH}" == "x86_64" || "${HOST_ARCH}" == "amd64" ]]; then
  DEFAULT_PLATFORM="linux/amd64"
fi

LINUX_PLATFORM="${OPENPEACH_LINUX_PLATFORM:-${DEFAULT_PLATFORM}}"
LINUX_IMAGE="${OPENPEACH_LINUX_IMAGE:-oven/bun:1-debian}"
IN_CONTAINER=0
BUILD_DIR_REL="${OPENPEACH_LINUX_BUILD_DIR:-native/compositor/build-linux}"

for arg in "$@"; do
  case "${arg}" in
    --in-container)
      IN_CONTAINER=1
      ;;
    --platform=*)
      LINUX_PLATFORM="${arg#*=}"
      ;;
    --image=*)
      LINUX_IMAGE="${arg#*=}"
      ;;
    -h|--help)
      cat <<'USAGE'
Usage: scripts/verify-linux-compositor.sh [--platform=linux/arm64|linux/amd64] [--image=oven/bun:1-debian]

Builds native/compositor -> libopenpeach_compositor.so on real Linux (natively on
Linux CI/hosts, or via Docker on macOS), runs ctest, and executes
packages/qa/test/real-device-120fps-gate.test.ts.
USAGE
      exit 0
      ;;
    *)
      echo "[verify-linux-compositor] ERROR: unknown argument: ${arg}" >&2
      exit 1
      ;;
  esac
done

run_linux_pipeline() {
  echo "[verify-linux-compositor] Running real Linux headless compositor verification"
  echo "[verify-linux-compositor] uname: $(uname -a)"
  echo "[verify-linux-compositor] repo:  ${REPO_ROOT}"
  echo "[verify-linux-compositor] build: ${BUILD_DIR_REL}"

  cd "${REPO_ROOT}"

  # Ensure Linux native build toolchain & Skia system libs are present in container
  if ! command -v cmake >/dev/null 2>&1 || ! command -v c++ >/dev/null 2>&1; then
    if command -v apt-get >/dev/null 2>&1 && [[ "$(id -u)" -eq 0 ]]; then
      echo "[verify-linux-compositor] Installing cmake, g++, ninja-build, freetype, fontconfig, EGL/Vulkan dev packages..."
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -qq
      apt-get install -y -qq --no-install-recommends \
        build-essential cmake ninja-build pkg-config ca-certificates curl unzip \
        libfreetype6-dev libfontconfig1-dev libgl-dev libegl1-mesa-dev libvulkan-dev \
        fonts-dejavu-core
    else
      echo "[verify-linux-compositor] ERROR: cmake and/or c++ not found on Linux host." >&2
      exit 1
    fi
  fi

  if ! command -v bun >/dev/null 2>&1; then
    echo "[verify-linux-compositor] ERROR: bun runtime not found in PATH." >&2
    exit 1
  fi

  echo "[verify-linux-compositor] Step 1/5: Resolving Linux prebuilt Skia (SKIA_DIR)..."
  SKIA_DIR="$(bun run scripts/fetch-skia.ts --print-dir)"
  echo "[verify-linux-compositor] SKIA_DIR=${SKIA_DIR}"

  echo "[verify-linux-compositor] Step 2/5: Building libopenpeach_compositor.so..."
  cmake -S native/compositor -B "${BUILD_DIR_REL}" -DSKIA_DIR="${SKIA_DIR}"
  cmake --build "${BUILD_DIR_REL}" --parallel

  local so_path="${REPO_ROOT}/${BUILD_DIR_REL}/libopenpeach_compositor.so"
  if [[ ! -f "${so_path}" ]]; then
    echo "[verify-linux-compositor] ERROR: expected shared library not found: ${so_path}" >&2
    exit 1
  fi
  ls -lh "${so_path}"

  echo "[verify-linux-compositor] Step 3/5: Running native C++ ctest..."
  ctest --test-dir "${BUILD_DIR_REL}" --output-on-failure

  echo "[verify-linux-compositor] Step 4/5: Running real-device-120fps-gate.test.ts (auto: Vulkan -> EGL -> CPU) on Linux..."
  OPENPEACH_COMPOSITOR_LIB="${so_path}" \
    bun test packages/qa/test/real-device-120fps-gate.test.ts

  echo "[verify-linux-compositor] Step 5/5: Running CPU stress profile gate (OPENPEACH_COMPOSITOR_BACKEND=cpu) on Linux..."
  OPENPEACH_COMPOSITOR_BACKEND=cpu \
  OPENPEACH_COMPOSITOR_LIB="${so_path}" \
    bun test packages/qa/test/real-device-120fps-gate.test.ts

  echo "[verify-linux-compositor] PASS: Linux libopenpeach_compositor.so build, ctest, auto/Vulkan gate, and CPU stress gate succeeded."
}

if [[ "${HOST_OS}" == "Linux" || "${IN_CONTAINER}" -eq 1 ]]; then
  run_linux_pipeline
  exit 0
fi

# Non-Linux host (e.g., macOS): dispatch into a real Linux Docker container.
echo "[verify-linux-compositor] Host OS is ${HOST_OS} (${HOST_ARCH}); checking Docker daemon for real Linux container (${LINUX_PLATFORM})..."

DOCKER_BIN="$(command -v docker || true)"
if [[ -z "${DOCKER_BIN}" || ! -x "${DOCKER_BIN}" ]]; then
  cat >&2 <<EOF
[verify-linux-compositor] FAIL-CLOSED: Docker CLI is not installed or not executable on ${HOST_OS} (${HOST_ARCH}).
  docker_path: ${DOCKER_BIN:-<not found>}
  target_platform: ${LINUX_PLATFORM}
  target_image: ${LINUX_IMAGE}
  required_steps:
    1. bun run scripts/fetch-skia.ts --print-dir
    2. cmake -S native/compositor -B ${BUILD_DIR_REL} -DSKIA_DIR="\$SKIA_DIR" && cmake --build ${BUILD_DIR_REL} --parallel
    3. ctest --test-dir ${BUILD_DIR_REL} --output-on-failure
    4. OPENPEACH_COMPOSITOR_LIB="\${PWD}/${BUILD_DIR_REL}/libopenpeach_compositor.so" bun test packages/qa/test/real-device-120fps-gate.test.ts
  note: Local macOS CPU-path smoke (OPENPEACH_COMPOSITOR_BACKEND=cpu) is NOT a substitute for real Linux headless verification.
  remediation: Install and start Docker Desktop (or Colima/OrbStack) on macOS, or run scripts/verify-linux-compositor.sh on a Linux CI runner.
EOF
  exit 2
fi

if ! "${DOCKER_BIN}" info >/dev/null 2>&1; then
  cat >&2 <<EOF
[verify-linux-compositor] FAIL-CLOSED: Docker CLI found at ${DOCKER_BIN}, but Docker daemon is not running or unreachable.
  target_platform: ${LINUX_PLATFORM}
  target_image: ${LINUX_IMAGE}
  remediation: Start the Docker daemon (Docker Desktop / Colima / OrbStack) and re-run scripts/verify-linux-compositor.sh, or run on a Linux CI runner.
EOF
  exit 2
fi

echo "[verify-linux-compositor] Launching Docker container (${LINUX_IMAGE}, ${LINUX_PLATFORM})..."
exec "${DOCKER_BIN}" run --rm \
  --platform "${LINUX_PLATFORM}" \
  -v "${REPO_ROOT}:/workspace" \
  -w /workspace \
  -e OPENPEACH_LINUX_BUILD_DIR="${BUILD_DIR_REL}" \
  "${LINUX_IMAGE}" \
  bash scripts/verify-linux-compositor.sh --in-container
