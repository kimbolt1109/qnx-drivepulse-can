# DrivePulse running on QNX 8.0 (QEMU)

Run on 2026-12-16 (KST). This page records what ran, how, what it showed and what it does not show.
The raw transcript is `qnx-run-drivepulse.txt`; `qnx-run-drivepulse-repeat.txt` is a second run.

## What ran

| Item            | Value                                                                                                                                                                  |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest           | QNX Neutrino 8.0.0, x86_64 (`uname -a`: `QNX qnxqemu 8.0.0 2026/10/30-09:10:05EDT x86pc x86_64`), from the QNX SDP 8.0 Quick Start Target Image for QEMU               |
| Emulator        | QEMU 11.1 on Windows 11, software emulation (TCG), default timing, 2 CPUs, 1.5 GB RAM                                                                                  |
| Program         | `qnx_pps_daemon`, x86_64, built with the QNX SDP 8.0.6 `qcc` (checksums in `SHA256SUMS.txt`)                                                                           |
| Input           | `native/replay/drivepulse.dbc` and `drivepulse-demo.txt` (60 frames)                                                                                                   |
| How they got in | embedded in a private copy of the boot image, see `qemu-harness/README.md` (`mkifs` strips symbols, so the guest copy is smaller than the file in `native/build-qnx8`) |

## What it showed

```sh
./qnx_pps_daemon drivepulse.dbc --replay drivepulse-demo.txt --pps-path /tmp/telemetry.pps > replay.out
diff replay.out drivepulse-demo.expected.txt        # the file the host build and CTest also produce
```

- Exit status 0; `replay done: 60 frames, 4 anomaly events`.
- `diff` prints nothing: **the 422 lines the daemon printed on QNX are identical to the expected file**
  (`REPLAY MATCHES EXPECTED`). The same result came out in all three runs in real-time-aligned modes
  (two default-timing runs and one `-icount shift=1,sleep=on` run).
- `/tmp/telemetry.pps` holds the PPS attribute lines the daemon wrote with `write()`:
  `ts:n:...`, `VehicleSpeed:n:87.250`, `crcValid:b:true`, `anomalies::` and so on.
- `slog2info` shows the four anomalies announced by `slog2f`:
  `CRC_MISMATCH`, `COUNTER_JUMP`, `ECU_TIMEOUT` (silent 65 ms, limit 60 ms) and `SLEW_EXCEEDED`.
- Without `--replay` the daemon looks for the CAN device and reports
  `cannot open /dev/can0: No such file or directory` (the VM has no CAN controller), exit 1.

One run with `-icount shift=1,sleep=off` printed an extra `ECU_TIMEOUT` (5 events, not 4): in that mode
the virtual clock jumps over idle time, so the daemon really saw a 262 ms silence
(`qnx-run-drivepulse-skipped-idle-time.txt`). A real-clock replay is only reproducible on a system that
does not stall for more than the 60 ms silence limit.

## What this does not show

- Frames from a real CAN controller: `/dev/can0` does not exist in the VM, so the live path
  (`poll` on `/dev/can0`) has not run.
- The aarch64le build: it compiles and links (see `QNX_BUILD.md`) but has not been run.
- A real PPS service: the SDP 8.0.6 sysroot and the QEMU image have none, so the PPS lines went to a
  regular file and were not compared with libpps output.
