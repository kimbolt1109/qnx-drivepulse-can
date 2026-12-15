# Submission checklist — DrivePulse QNX (Devpost: qnx.devpost.com)

Backup entry (see `scripts/wave7-qnx-backup-ranking.md` in the workspace root
repo). Deadline: Tue 2026-12-15 14:00 ET. Nothing below has been submitted;
every step is a human step (no automated submission from this repo).

## Project identity

- Name: DrivePulse QNX — CAN decoding, anomaly watchdog and PPS telemetry
  for a QNX 8.0 cockpit (`qnx-drivepulse-can`)
- Track/category targeted: confirm the exact label on the Devpost form;
  closest fit is an automotive/embedded QNX application (CAN → PPS daemon +
  cockpit front-end). Do not present the TypeScript cockpit as the QNX
  component — the QNX component is the native PPS daemon.
- Bonuses targeted:
  - Best Codelab/Tutorial ($3,500): `docs/CODELAB.md` exists.
  - Best Use of QNX-specific tech ($3,500): **secondary/cautious.** The
    daemon in `native/platform/qnx8/qnx_pps_daemon.cpp` writes PPS
    attribute lines (`key:n:1`, `key:b:true`, `key::text`) to
    `/pps/drivepulse/telemetry` (or `--pps-path`) and uses
    `slog2_register`/`slog2f`. It polls `/dev/can0` (`O_RDONLY`,
    `poll(POLLIN)`) and reads `RawCanMessage` structs. It **builds with the
    real QNX SDP 8.0.6 `qcc`** for x86_64 and aarch64le with zero warnings
    (`docs/evidence/QNX_BUILD.md`) and **runs on QNX 8.0 under QEMU** (x86_64): the
    60-frame replay output equals the expected file and the anomalies are logged through
    slog2 (`docs/evidence/QNX_RUN.md`). Not run: a real CAN controller and the aarch64le
    build.
    It does not use libpps: the SDP 8.0.6 sysroot has no `sys/pps.h` or
    `libpps`, so the lines come from the C++ encoder that the parity tests
    pin to the TS codec (strings are `key::value`, like the real PPS wire
    form). The lines were not compared byte for byte with libpps output.
    Tick this bonus if "runs on QNX under emulation, without CAN hardware or a PPS service"
    is acceptable to you.

## Devpost form mapping (judging criteria)

- Technological Implementation: TS decoder + anomaly watchdog
  (`packages/can-core/`), HTTP/SSE API (`apps/api/`), cockpit (`apps/web/`),
  and a C++17 mirror decoder (`native/core/can_dbc_decoder.cpp`) asserted
  bit-exact against the same golden vectors
  (`tests/fixtures/can_vectors.json`) in both languages. Verified locally
  2026-12-09, in the repo's order `build` → `lint` → `test`:
  `pnpm run build` exit 0, `pnpm run lint` exit 0 (incl. prettier check),
  `pnpm run test` exit 0 (can-core 68, api 32, web 15 = 115 tests, re-run 2026-12-15).
  The host native tree was rebuilt inside the existing `native/build`
  (exit 0) and its CTest parity suite passed 1/1 the same day — the
  binaries there had been stale (pre-dating the 2026-12-05 Motorola fix)
  and are now fresh. The QNX `qcc` cross-build and the QEMU replay are done
  (`docs/evidence/QNX_BUILD.md`, `docs/evidence/QNX_RUN.md`); the `/dev/can0` capture on a
  Pi 5 remains a human step and is **unverified**.
- Design: one shared golden-vector contract across TS and C++; standard
  Vector Motorola (`@0`) semantics in both decoders (owner decision
  2026-12-05, Gate #2 record); cockpit falls back to local replay when the
  API is down.
- Potential Impact: automotive ECUs and test rigs on QNX — spoofed CRC,
  frozen counters, silent ECUs and impossible slew rates flagged at the
  frame layer, on the PPS bus QNX tooling already watches.
- Innovation & AI Creativity: BigInt 1–64-bit Intel/Motorola extraction
  (no 32-bit truncation), SAE J1850 CRC-8, PPS documents a QNX
  engineer can `cat` live (the host codec emits delta documents with
  only changed keys; the daemon encodes the full attribute set per frame).

## Verified numbers allowed in the submission text

- Host API smoke (2026-12-09, built API on a scratch port):
  `GET /api/v1/health` → `{"status":"ok",...,"scenarios":4}`;
  `POST /api/v1/decode` of the README frame → DRIVE_STATUS,
  `crcValid:true`, VehicleSpeed 87.25 km/h, EngineRpm 2450.5, PPS delta
  text emitted; `GET /api/v1/stream?scenario=can-spoof-attack&once=true`
  → HTTP 200 with `CRC_MISMATCH` anomalies in the stream.
- `& .\native\build\Release\host_can_cli.exe --dbc "<fixture.dbc>" --id 0x100 15 22 4a 26 f6 56 69 00`
  exit 0 with the same decoded values (VehicleSpeed 87.250 km/h) and PPS
  text (its `ts:n:0` carries no timestamp input — do not claim byte-for-byte
  equality with the API output).
- Tests: 112 passed on 2026-12-09 (re-run before submitting; order matters:
  `build` before `lint`/`test`).
- No QNX target claims: no `/dev/can0` capture, QEMU or Pi 5 numbers exist.

## Human steps (exact)

1. Create the public repo and push this directory (licence file `LICENSE`
   is present, MIT — confirm it is the licence you intend before pushing).
2. Register on https://qnx.devpost.com/ and start the submission; tick the
   Codelab bonus and link `docs/CODELAB.md`. Tick Best Use of QNX-specific
   tech only under the condition stated above.
3. Install QNX SDP 8.0 (free non-commercial licence via a myQNX account),
   then `HUMAN_WORK_LIST.md` section 1 exactly:
   `source ~/qnx800/qnxsdp-env.sh`, `native/scripts/build_qnx8.sh aarch64le`
   (bash on the SDP host; expect `native/build-qnx8-aarch64le/qnx_pps_daemon`). Then section 2
   (QEMU startup/`slog2` proof only — the QEMU `virt` machine has no CAN
   controller) and section 3 (Pi 5 + CAN HAT, `RawCanMessage` layout check
   against your driver, PPS string-encoding check). Generate the DBC there
   with the `node -e ... > drivepulse.dbc` command in section 0.3 (bash
   there; section 0.3 gives the PowerShell form first).
4. Record the <3 min video following `docs/DEMO_SCRIPT.md`; upload
   public/unlisted and paste the URL.
5. Paste into the form: repo URL, video URL, README introduction (including
   its QNX status blockquote), README Quickstart commands in
   `setup` → `build` → `lint` → `test` order.
6. Submit before Tue 2026-12-15 14:00 ET. Community voting runs Jan 15–29
   2027; one vote per person, no vote manipulation.
