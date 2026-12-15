# Demo script — DrivePulse QNX (under 3 minutes)

Record the built product, not promises. Host numbers are from runs executed
2026-12-09 on this machine (pnpm gates, native rebuild + CTest, API smoke,
`host_can_cli`). Beats marked **[human: SDP target]** must be recorded on a
machine with QNX SDP 8.0 and, for real frames, CAN hardware — do not
narrate them as done until they have actually run there.

Commands are shown for Windows PowerShell 5.1 (the recording machine).
Bash equivalents: `curl.exe ...` → `curl ...` (in PowerShell, bare `curl`
is the `Invoke-WebRequest` alias and rejects curl flags — verified
2026-12-09); `& $ctest ...` → `ctest ...` (CMake bin on PATH);
the 0:55 DBC pre-step → the `node -e ... > drivepulse.dbc` one-liner in
`HUMAN_WORK_LIST.md` section 0.3 (bash only — PowerShell 5.1 strips the
inner double quotes from the `node -e` argument, verified 2026-12-09).

Run every beat from the `qnx-drivepulse-can` repo root. Before recording,
check port 3001 is actually this API (`scenarios:4` in the health body) —
another local app may hold it (observed 2026-12-09). Before recording
(PowerShell) — bare `ctest` is not on PATH on this machine (verified
2026-12-09: `CommandNotFoundException`), so use the VS2022 path:

```powershell
$ctest = 'C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\ctest.exe'
```

## 0:00–0:20 — cockpit first (visual proof)

```powershell
pnpm run build
```

Then, in a second terminal (this blocks — leave it running; `APP_PORT`
3001 is the default, set it explicitly only to change it):

```powershell
pnpm --filter @drivepulse/api dev
```

And in a third terminal:

```powershell
pnpm --filter @drivepulse/web dev      # cockpit on http://localhost:5173; local replay if API down
```

Open the cockpit on `city-cruise`: gauges live, PPS wire viewer scrolling.
Narration: "A digital cockpit fed by decoded CAN: speed, RPM, gear,
coolant — every frame checked by a watchdog before it reaches the dials."

## 0:20–0:55 — spoof attack

Switch the scenario to `can-spoof-attack`. "Every fourth frame now carries
a forged CRC-8. The watchdog flags `CRC_MISMATCH`, the banner fires, and
the PPS delta stream shows `anomalies::CRC_MISMATCH` (strings have an empty
type in the real PPS wire form, so this is what a QNX PPS consumer
watches)."

## 0:55–1:25 — API + decoder parity (terminal proof)

Before this beat, generate the DBC the native CLI reads (PowerShell; the
CLI exits 1 with `cannot open drivepulse.dbc` without it):

```powershell
$fixture = Get-Content tests\fixtures\can_vectors.json -Raw | ConvertFrom-Json
Set-Content -Path drivepulse.dbc -Value $fixture.dbc -NoNewline -Encoding ascii
```

```powershell
curl.exe -s http://localhost:3001/api/v1/scenarios
curl.exe --% -s -X POST http://localhost:3001/api/v1/decode -H "content-type: application/json" -d "{\"frames\":[{\"id\":256,\"data\":[21,34,74,38,246,86,105,0],\"timestampMs\":1000}]}"
& .\native\build\Release\host_can_cli.exe --dbc drivepulse.dbc --id 0x100 15 22 4a 26 f6 56 69 00
```

(The `--%` stop-parsing token is required in PowerShell 5.1: a plain
`-d '{"frames":...}'` loses its inner double quotes and the API returns
`{"error":"request body must be valid JSON"}` — verified 2026-12-09.
Bash equivalent, single line: `curl -s -X POST localhost:3001/api/v1/decode -H 'content-type: application/json' -d '{"frames":[{"id":256,"data":[21,34,74,38,246,86,105,0],"timestampMs":1000}]}'`.)

"Same bytes, two implementations: TypeScript and the C++17 mirror both
decode DRIVE_STATUS — VehicleSpeed 87.25 km/h, CRC valid — and both emit
the PPS delta. (The CLI prints `ts:n:0` because it takes no timestamp
input; the API prints `VehicleSpeed:n:87.250` in its PPS text.)"

## 1:25–1:50 — gates

```powershell
pnpm run test
& $ctest --test-dir native/build -C Release --output-on-failure
```

"112 TypeScript tests and the native parity CTest, all green — the same
golden vectors assert bit-exact decoding in both languages, Motorola
`@0` included."

## 1:50–2:40 — QNX daemon **[human: SDP target]**

On the SDP host / QNX target (bash):

```bash
source ~/qnx800/qnxsdp-env.sh
native/scripts/build_qnx8.sh aarch64le
# on the Pi 5 with CAN HAT, daemon publishing to PPS:
qnx_pps_daemon drivepulse.dbc &
cat /pps/drivepulse/telemetry
```

Narration (only if recorded): "On QNX 8.0 the C++ decoder becomes a PPS
daemon: frames off `/dev/can0`, anomalies announced via `slog2f`, deltas
published where QNX tooling already looks."

If the Pi 5 beat has not run, end with: "The QNX daemon **builds with the QNX SDP
8.0.6 compiler** for x86_64 and aarch64le and **ran on QNX 8.0 under QEMU**: the
60-frame replay matched the expected output (`docs/evidence/QNX_BUILD.md`,
`docs/evidence/QNX_RUN.md`). Real CAN frames need a CAN HAT on a Pi 5, which has not
been run; the steps are in `HUMAN_WORK_LIST.md` section 3."

## 2:40–3:00 — close

Point at `docs/CODELAB.md`: "CAN awfulness, caught at frame zero — in the
browser today, on the PPS bus on target."
