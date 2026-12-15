#!/usr/bin/env bash
# Cross build the DrivePulse QNX 8.0 PPS daemon with QNX SDP 8.0.
#
#   export QNX_HOST=... QNX_TARGET=...   # or: source ~/qnx800/qnxsdp-env.sh
#   ./scripts/build_qnx8.sh [aarch64le|x86_64]

set -euo pipefail

cd "$(dirname "$0")/.."

: "${QNX_HOST:?source the QNX SDP 8.0 environment first (qnxsdp-env.sh)}"
: "${QNX_TARGET:?source the QNX SDP 8.0 environment first (qnxsdp-env.sh)}"

QNX_ARCH="${1:-aarch64le}"
BUILD_DIR="build-qnx8-${QNX_ARCH}"

cmake -S . -B "${BUILD_DIR}" \
  -DCMAKE_TOOLCHAIN_FILE=cmake/qnx8-toolchain.cmake \
  -DQNX_ARCH="${QNX_ARCH}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCAN_VECTORS_PATH="$(cd .. && pwd)/tests/fixtures/can_vectors.json"

cmake --build "${BUILD_DIR}" --config Release --target qnx_pps_daemon

echo "built ${BUILD_DIR}/qnx_pps_daemon for ${QNX_ARCH}"
echo "copy it to the target and run: ${QNX_ARCH}/qnx_pps_daemon drivepulse.dbc"
