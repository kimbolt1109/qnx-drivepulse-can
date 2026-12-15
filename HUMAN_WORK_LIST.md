# Human work list

Everything below needs hardware, a licensed toolchain or a person, so it is not
verified on this laptop. Each item has the exact command or step to finish it.

Status 2026-12-16: section 1 (the `qcc` cross build) is done, and section 2 (QEMU boot, replay)
is done for x86_64 (`docs/evidence/QNX_RUN.md`); section 3 (Pi 5 and CAN HAT) is still open. The
dated wave notes further down describe the state when they were written, including "stub
syntax-check only".

## 0. Accounts and hardware (before anything else)

1. Create a free myQNX account at https://www.qnx.com/myqnx and request the
   non-commercial QNX Software Development Platform (SDP) 8.0 licence. Install SDP 8.0
   on a Linux or macOS machine; the QNX 8.0 aarch64le image for QEMU or the Pi 5 comes
   from the same download.
2. For the `/dev/can0` run you need a Raspberry Pi 5 with a CAN HAT (MCP2518FD-class
   SPI controller) and a CAN transceiver or a second CAN node to send frames. No part is
   ordered or configured by this repository.
3. Write the DBC the daemon reads from the shared fixture (run from the repository root).
   Windows PowerShell form (the bash one-liner underneath loses its inner
   quotes in PowerShell 5.1 and writes a 0-byte file — verified 2026-12-09):

   ```powershell
   $fixture = Get-Content tests\fixtures\can_vectors.json -Raw | ConvertFrom-Json
   Set-Content -Path drivepulse.dbc -Value $fixture.dbc -NoNewline -Encoding ascii
   ```

   Bash equivalent:

   ```sh
   node -e 'process.stdout.write(require("./tests/fixtures/can_vectors.json").dbc)' > drivepulse.dbc
   ```

## 1. QNX SDP 8.0 cross build (done 2026-12-16 with SDP 8.0.6)

`native/platform/qnx8/qnx_pps_daemon.cpp` builds with the real QNX SDP 8.0.6 `qcc` for
x86_64 and aarch64le with zero warnings; logs, checksums and repeat steps are in
`docs/evidence/QNX_BUILD.md`. The SDP 8.0.6 sysroot has no `sys/pps.h` or `libpps`, so the
daemon writes the PPS attribute lines itself (details on that page). On a Linux/macOS
machine with SDP 8.0:

```sh
source ~/qnx800/qnxsdp-env.sh
native/scripts/build_qnx8.sh aarch64le
```

Expect `native/build-qnx8-aarch64le/qnx_pps_daemon`. It links `libslog2` and the C/C++
runtimes. Logging goes through `slog2_register` then
`slog2f(buffer, code, severity, format, ...)`. `build_qnx8.sh` itself was not run here; the
direct `qcc` command in `docs/evidence/QNX_BUILD.md` (both targets) and the CMake toolchain
behind the script (x86_64, on a Windows host) were.

## 2. QEMU boot of the QNX image

```sh
# done on Windows with the harness in docs/evidence/qemu-harness (see docs/evidence/QNX_RUN.md);
# this script boots the x86_64 image with its real layout:
QNX_IMAGE_DIR=~/qnx800/images/qemu/qemu/output native/scripts/run_qemu.sh
```

Inside the guest: `qnx_pps_daemon drivepulse.dbc &` then
`cat /pps/drivepulse/telemetry`. Needs QEMU 8+ and a QNX 8.0 image. The SDP 8.0.6 QEMU
quickstart image lists no PPS service in its build manifests, so there add
`--pps-path /tmp/telemetry.pps` to the daemon and `cat` that file instead.
The QEMU machine has no CAN controller, so feed the daemon with its replay input
instead (README, "Replay mode"): `qnx_pps_daemon drivepulse.dbc --replay drivepulse-demo.txt`
prints the decoded frames and must match `native/replay/drivepulse-demo.expected.txt`.
Reading frames from a real `/dev/can0` still needs step 3.

## 3. Raspberry Pi 5 / `/dev/can0` capture

1. Flash QNX 8.0 to the Pi 5, start the CAN driver for `/dev/can0` at 500 kbit/s.
2. Copy `qnx_pps_daemon` and `drivepulse.dbc` to the target.
3. Check the frame layout: the daemon reads `struct { uint32 id; uint8 length; uint8 data[8]; }`
   records from `/dev/can0` (`RawCanMessage`). Compare it with the record your QNX CAN
   driver actually returns and adjust the struct if it differs.
4. Run `qnx_pps_daemon drivepulse.dbc &` and `cat /pps/drivepulse/telemetry`.
5. Replay the `frame` bytes of `tests/fixtures/can_vectors.json` onto the bus with
   `cansend` and confirm the decoded values and the anomalies match the TypeScript
   output. The real PPS encoder and this repo's wire form both write strings as
   `anomalies::CRC_MISMATCH` (empty type).

## 4. Video demo (under 3 minutes) + Devpost submission

1. Record: `pnpm run test`, the cockpit's spoof and dropout scenarios, the CTest
   parity run, and the PPS wire viewer.
2. Submit the Devpost entry with the repository URL, the QNX track and a link to
   `docs/CODELAB.md`.

## 5. Remaining defaults to revisit

- The cockpit defaults to the `city-cruise` scenario; there is no env var to change it.
- The PPS output path is a file on the host and `/pps/drivepulse/telemetry` on QNX;
  the `createFrameDelta` field order (`ts`, `msgId`, signals, `crcValid`, `anomalies`)
  is the contract both sides share.

## Wave 11 second-pass verification (2026-12-09)

`docs/DEMO_SCRIPT.md` beats were executed literally on Windows/PowerShell
5.1 (see `scripts/wave11-qnx-backups-smoke.md` in the workspace root for
the per-beat table and the shell-form fixes). The QNX SDP steps above
remain **unverified** — no SDP 8.0 on this machine, and the cockpit
browser click-through was not exercised headless (HTTP/SSE equivalence
only).

## 6. Host native (Windows) clean build — verified 2026-12-09 (wave 13)

This section previously had no host-native instructions; use the
`## Native companion` block in `README.md` verbatim. On this machine
`cmake`/`ctest` are not on PATH, so the README defines `$cmake`/`$ctest`
as the VS2022 full paths and pins `-G "Visual Studio 17 2022"` (the VS
generator is multi-config, so `-DCMAKE_BUILD_TYPE=Release` is dropped —
CMake warns it was not used; select Release with `--config Release` /
`-C Release`). Proven from a robocopy clone with `native/build` absent
fresh configure -> build -> `& $ctest --test-dir native/build -C Release --output-on-failure` (`can_decoder_parity`
Passed) -> `host_can_cli` parity spot (VehicleSpeed 87.250, `crcValid`
true); see `scripts/wave13-native-clone.md` in the workspace root. This
is a **host Windows build only** — the QNX SDP steps in sections 1-3
above remain unverified.

## Wave 13 shell-form pass (2026-12-09, Worker BV)

HWL/README/CODELAB shell snippets audited in PowerShell 5.1 (evidence:
`scripts/wave13-qnx-shell.md` in the workspace root): bare `curl` (the
`Invoke-WebRequest` alias), `\`-continued JSON posts, bare
`cmake`/`ctest`, and the `node -e ... > drivepulse.dbc` quoting form fail
literally in PowerShell; the host fences now use `curl.exe` (+`--%` for
JSON), the `$cmake`/`$ctest` full-path forms with `-C Release`, and the
`ConvertFrom-Json` + `-Encoding ascii` DBC pre-step, with the bash forms
noted as equivalents. The QNX SDP/QEMU/Pi 5 steps above are bash steps
for the SDP host/target and remain **unverified** — parse-reviewed
only, not executed here.

## Wave 13 SUBMISSION shell-form pass (2026-12-09, Worker CT)

`SUBMISSION.md` snippets audited in PowerShell 5.1 (evidence:
`scripts/wave13-qnx-subshell.md` in the workspace root): the bare
`host_can_cli --dbc <fixture.dbc> ...` span (PS parse FAIL + bare name
not found / not on PATH) expanded to the `& .\native\build\Release\host_can_cli.exe --dbc "<fixture.dbc>" ...`
form (executed with the fixture DBC: exit 0), and the SDP `source`/
build-script and `node -e ... > drivepulse.dbc` references labelled
bash on the SDP host (the PowerShell DBC form is in section 0.3 above).
SDP/QEMU/Pi 5 steps remain **unverified**.

## Wave 14 CODELAB literal execution (2026-12-09, Worker DI)

`docs/CODELAB.md` executed top-to-bottom as written on this Windows
host (evidence: `scripts/wave14-di-codelab.md` in the workspace
root): §1 counts corrected to can-core 65 + API 32 + web 15 = 112
tests (all green, `pnpm run lint` exit 0), §3 anomaly shape corrected
to `anomalies[0].code` = `"CRC_MISMATCH"`. The §2/§3 decode beats,
§4 SSE feed, and §5 native parity + DBC/CLI beat (`VehicleSpeed`
87.250, `crcValid:true`) all reproduced as documented. SDP/QEMU/Pi 5
steps remain **unverified** — parse-only, not executed.

## Wave 14 README quickstart literal pass (2026-12-09, Worker CX)

`README.md` Quickstart and Native companion fences executed literally
in-tree (evidence: `scripts/wave14-cx-readme.md` in the workspace root):
`setup`/`build`/`lint`/`test` exit 0 (can-core 65, api 32, web 15 = 112
tests); both dev lines verified individually against live probes and
PID-killed (ports 3001/5173 free after); native configure/build/CTest
(`can_decoder_parity` 1/1) exit 0. Two README fixes: the dev lines are
now split into one fence per terminal (each blocks its terminal), and
the native fence now writes `drivepulse.dbc` from the shared fixture
before the CLI line (post-fix CLI decodes `VehicleSpeed 87.250`,
exit 0; `pnpm run lint` re-run exit 0 after the edits). SDP/QEMU/Pi 5
steps remain **unverified**.

## Wave 14 primitive-naming pass (2026-12-09, Worker EA)

`SUBMISSION.md` QNX primitive claims grep-verified against
`native/platform/qnx8/qnx_pps_daemon.cpp` (evidence:
`scripts/wave14-ea-primitives.md` in the workspace root): PPS encoder
calls, `/pps/drivepulse/telemetry`, `slog2_register`/`slog2f` present
as claimed; one MISSING sentence added naming the `poll(POLLIN)` loop
on `/dev/can0` reading `RawCanMessage` structs, and the Innovation
bullet's "PPS delta documents" scoped (host codec emits deltas;
daemon encodes the full attribute set per frame). Daemon remains
**unverified** (stub syntax-check only); `pnpm run lint` re-run
exit 0 after the SUBMISSION edit.

## Wave 14 native-comment audit (2026-12-09, Worker EC)

Native C++ comment claims verified against the code they annotate
(evidence: `scripts/wave14-ec-comments.md` in the workspace root):
three OVERSTATED comments fixed (comment text only) - daemon header
no longer claims a replay IPC channel or delta publishes (full
attribute set per frame), `signal_bit_positions` docblock now scoped
to Motorola MSB-first, and the watchdog docblock drops "bit for bit"
vs the TS mirror. Native rebuild/CTest exit 0 (1/1); `pnpm run lint`
exit 0. Daemon remains **unverified** (stub syntax-check only).
