# QEMU harness used for the QNX run evidence

These scripts boot the _QNX SDP 8.0 Quick Start Target Image for QEMU_ under QEMU on a Windows
host, give the serial console a shell, run the daemon(s) and save the transcript. They are the
tools that produced the `qnx-run-*.txt` files next to this folder. Paths assume the SDP is
installed in `%USERPROFILE%\qnx800` and QEMU for Windows in `C:\qemu`; adjust them to your machine.

What they do, and why:

1. `dumpifs -x` extracts the image's boot file (`output/ifs.bin`) into `ifs_x/`.
2. `build_ifs.py <files...>` rebuilds a **private copy** of that boot image with `mkifs`:
   - the programs and data files you pass are embedded under `/proc/boot/` (copying 150 KB
     through the emulated serial port is too slow);
   - the serial console runs `ksh` instead of `login`, so no password is needed in this local,
     throw-away VM. The original image and disk are never modified: the disk is a qcow2 overlay
     (`qemu-img create -f qcow2 -b disk-qemu -F raw overlay.qcow2 48G`).
   - `mkifs` strips symbol tables, so the embedded programs are smaller than the files in
     `native/build` (same build, no symbols).
3. `vm.py` starts `qemu-system-x86_64 -machine pc -kernel ifs_new.bin -drive overlay.qcow2,if=ide`
   with the serial port on a loopback TCP socket and exposes `run(cmd)`.
4. `run_*.py` boots, waits for the boot scripts to finish (`Process count:`), runs the commands
   and writes the transcript.

Timing modes (QEMU runs in software emulation; WHPX failed on the test machine):

- ServoRT: `-smp 1 -icount shift=1,sleep=off`. Without a deterministic virtual clock the emulated
  1 kHz timer jitters by more than the 1.5 ms deadline and the watchdog (correctly) brakes
  immediately; see `qnx-run-servort-wallclock-time.txt`.
- DrivePulse: default timing (or `-icount shift=1,sleep=on`). With `sleep=off` the virtual clock
  jumps over idle time, which shows up as a real `ECU_TIMEOUT` in the replay;
  see `qnx-run-drivepulse-skipped-idle-time.txt`.
