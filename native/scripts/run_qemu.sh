#!/usr/bin/env bash
# Boot a QNX 8.0 image under QEMU and run the DrivePulse PPS daemon against a
# replayed CAN frame stream. The image and the board network are not available on
# this machine, so this script is a documented, ready-to-run recipe.
#
#   1. Get the QNX 8.0 aarch64le target image from QNX (MyQNX / SDP 8.0).
#   2. Cross build the daemon:  ./scripts/build_qnx8.sh aarch64le
#   3. Run QEMU with the image and the built binary:
#      ./scripts/run_qemu.sh /path/to/qnx800-aarch64le.img build-qnx8-aarch64le/qnx_pps_daemon

set -euo pipefail

IMAGE="${1:?usage: run_qemu.sh <qnx8 image> <qnx_pps_daemon binary> [dbc]}"
DAEMON="${2:?usage: run_qemu.sh <qnx8 image> <qnx_pps_daemon binary> [dbc]}"
DBC="${3:-drivepulse.dbc}"

command -v qemu-system-aarch64 >/dev/null 2>&1 || {
  echo "qemu-system-aarch64 is not installed; install QEMU 8+ first" >&2
  exit 1
}

echo "Booting QNX 8.0 under QEMU; inside the guest run:"
echo "  ${DAEMON} ${DBC} &"
echo "  cat /pps/drivepulse/telemetry"

qemu-system-aarch64 \
  -m 1024 \
  -machine virt \
  -cpu cortex-a72 \
  -nographic \
  -kernel "${IMAGE}" \
  -append "console=ttyAMA0"
