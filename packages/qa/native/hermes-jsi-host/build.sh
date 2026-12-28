#!/usr/bin/env bash
# Reproducible build script for libhermes (HBC v98) and openpeach-hermes-jsi-host.
#
# Pinned upstream tag: facebook/hermes @ hermes-v250829098.0.9 (HBC version 98, React Native 0.86.x)
#
# Usage:
#   ./build.sh [INSTALL_DIR] [WORK_DIR]
#
# Defaults:
#   INSTALL_DIR = "${HOME}/.openpeach/tools/hermes"
#   WORK_DIR    = "${TMPDIR:-/tmp}/openpeach-hermes-build"
#
# Prerequisites: git, cmake, ninja, python3, C++20 compiler (Xcode CLT / clang++), SQLite3 dev headers.
set -euo pipefail

HERMES_TAG="${HERMES_TAG:-hermes-v250829098.0.9}"
HERMES_REPO="${HERMES_REPO:-https://github.com/facebook/hermes.git}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="${1:-${HOME}/.openpeach/tools/hermes}"
WORK_DIR="${2:-${TMPDIR:-/tmp}/openpeach-hermes-build}"

HERMES_SRC="${WORK_DIR}/hermes-src"
HERMES_BUILD="${WORK_DIR}/hermes-build"
HOST_BUILD="${WORK_DIR}/jsi-host-build"

mkdir -p "${WORK_DIR}" "${INSTALL_DIR}/bin" "${INSTALL_DIR}/lib"

if [[ ! -d "${HERMES_SRC}/.git" ]]; then
  echo "==> Cloning ${HERMES_REPO} at tag ${HERMES_TAG}"
  git clone --depth 1 --branch "${HERMES_TAG}" "${HERMES_REPO}" "${HERMES_SRC}"
fi

echo "==> Configuring and building Hermes (${HERMES_TAG})"
cmake -S "${HERMES_SRC}" -B "${HERMES_BUILD}" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DHERMES_ENABLE_DEBUGGER=OFF \
  -DHERMES_BUILD_SHARED_JSI=ON
cmake --build "${HERMES_BUILD}" --target hermes hermesc hermesvm jsi

echo "==> Configuring and building openpeach-hermes-jsi-host"
cmake -S "${SCRIPT_DIR}" -B "${HOST_BUILD}" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DHERMES_SRC_DIR="${HERMES_SRC}" \
  -DHERMES_BUILD_DIR="${HERMES_BUILD}"
cmake --build "${HOST_BUILD}"

echo "==> Installing binaries and shared libraries into ${INSTALL_DIR}"
cp "${HERMES_BUILD}/bin/hermes" "${INSTALL_DIR}/bin/hermes"
cp "${HERMES_BUILD}/bin/hermesc" "${INSTALL_DIR}/bin/hermesc"
cp "${HOST_BUILD}/openpeach-hermes-jsi-host" "${INSTALL_DIR}/bin/openpeach-hermes-jsi-host"
cp "${HERMES_BUILD}/lib/libhermesvm."* "${INSTALL_DIR}/lib/" 2>/dev/null || true
cp "${HERMES_BUILD}/jsi/libjsi."* "${INSTALL_DIR}/lib/" 2>/dev/null || true

echo "==> Done. Set OPENPEACH_HERMES_JSI_HOST_BIN=${INSTALL_DIR}/bin/openpeach-hermes-jsi-host or use default ~/.openpeach/tools/hermes."
