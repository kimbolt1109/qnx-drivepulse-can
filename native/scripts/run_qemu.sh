#!/usr/bin/env bash
# Boot the QNX SDP 8.0 "Quick Start Target Image for QEMU" (x86_64) for the DrivePulse daemon.
#
# The image is installed by QNX Software Center under <sdp>/images/qemu and unpacked with its
# unpack_qemu_image.sh. Its layout is output/ifs.bin (multiboot boot image) plus output/disk-qemu
# (raw MBR disk with an IDE controller and a virtio network card), and it boots with -kernel.
#
# Status: the boot recipe below is the one verified on 2026-12-16, on a Windows host with QEMU 11.1
# (docs/evidence/QNX_RUN.md; the harness in docs/evidence/qemu-harness/ drives it). This bash
# script itself has not been run on Linux or macOS. The serial console asks for a login; copying
# the daemon in with scp needs the ssh key or password of the image you built, which this
# repository does not contain.
#
#   QNX_IMAGE_DIR=~/qnx800/images/qemu/qemu/output ./scripts/run_qemu.sh
set -euo pipefail

cd "$(dirname "$0")/.."
IMAGE_DIR="${QNX_IMAGE_DIR:-$HOME/qnx800/images/qemu/qemu/output}"
SSH_PORT="${SSH_PORT:-2222}"
DAEMON=build-qnx8-x86_64/qnx_pps_daemon

[ -f "${IMAGE_DIR}/ifs.bin" ] && [ -f "${IMAGE_DIR}/disk-qemu" ] || {
    echo "missing ${IMAGE_DIR}/ifs.bin or disk-qemu: install the Quick Start Target Image for QEMU first" >&2
    exit 1
}
[ -x "${DAEMON}" ] || { echo "build first: ./native/scripts/build_qnx8.sh x86_64 (or docs/evidence/build_qnx8.cmd on Windows)" >&2; exit 1; }

# Work on a copy-on-write overlay so the installed image stays pristine.
OVERLAY="$(mktemp -d)/overlay.qcow2"
qemu-img create -f qcow2 -b "${IMAGE_DIR}/disk-qemu" -F raw "${OVERLAY}" 48G >/dev/null

echo "Booting QNX 8.0; the serial console is this terminal (leave QEMU with Ctrl-a x)."
echo "Then copy and run the daemon, for example:"
echo "  scp -P ${SSH_PORT} ${DAEMON} replay/drivepulse.dbc replay/drivepulse-demo.txt <user>@localhost:/tmp/"
echo "  ssh -p ${SSH_PORT} <user>@localhost 'cd /tmp && ./qnx_pps_daemon drivepulse.dbc --replay drivepulse-demo.txt --pps-path /tmp/telemetry.pps'"
echo "The output must equal replay/drivepulse-demo.expected.txt (docs/evidence/QNX_RUN.md)."
exec qemu-system-x86_64 -machine pc -m 1536 ${QEMU_CPU_ARGS:--smp 2} \
    -kernel "${IMAGE_DIR}/ifs.bin" \
    -drive "file=${OVERLAY},if=ide,format=qcow2" \
    -netdev "user,id=n0,hostfwd=tcp::${SSH_PORT}-:22" -device virtio-net-pci,netdev=n0 \
    -serial mon:stdio -nographic
