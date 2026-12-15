# DrivePulse QNX

An automotive digital cockpit for a QNX 8.0 target. `@drivepulse/can-core` decodes
Vector DBC signals bit for bit, checks SAE J1850 CRC-8, watches for spoofed frames,
dropped ECUs, frozen rolling counters and impossible slew rates, and speaks the QNX
PPS delta wire form (`@telemetry`, `key:n:val`). `@drivepulse/api` replays realistic
driving scenarios over HTTP + SSE, and `@drivepulse/web` is the cockpit itself:
speed, RPM, gear, coolant and battery gauges, a raw CAN frame inspector, red
`CAN ANOMALY` annunciators and a live `/pps/drivepulse/telemetry` wire viewer.
`native/` is the C++17 mirror of the decoder that becomes the QNX daemon.

> The QNX daemon `qnx_pps_daemon` builds with the real QNX SDP 8.0.6 `qcc` for x86_64
> and aarch64le with zero warnings (`docs/evidence/QNX_BUILD.md`) and **runs on QNX 8.0
> under QEMU** (x86_64): the 60-frame replay prints exactly the expected output, writes the
> PPS lines and logs the four anomalies through slog2 (`docs/evidence/QNX_RUN.md`).
> Not verified: a real CAN controller (`/dev/can0`), the Raspberry Pi 5 run and a real PPS
> service. Everything else — the TypeScript suites and the host C++ build + CTest parity suite —
> is verified by the commands below.

## Quickstart

```powershell
pnpm run setup    # install workspace dependencies
pnpm run build    # packages/can-core/dist, apps/api/dist, apps/web/dist
pnpm run lint     # eslint + tsc --noEmit per package, prettier --check
pnpm run test     # vitest per package
```

Then start the dev servers, one per terminal — each command blocks its
terminal until Ctrl+C, so the second cannot follow the first in the same
terminal:

```powershell
pnpm run dev      # terminal 1: @drivepulse/api on APP_PORT (3001) with reload
```

```powershell
pnpm --filter @drivepulse/web dev   # terminal 2: cockpit on Vite; local replay if the API is down
```

Verify in this order: `setup` → `build` → `lint` → `test`. `apps/api` and
`apps/web` type-check and test against the built `packages/can-core/dist`, so
`lint` and `test` fail until `build` has run.

## API

| Route                                    | What it does                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `GET /health`, `/api/v1/health`          | liveness plus the number of built-in scenarios                           |
| `GET /api/v1/scenarios`                  | `city-cruise`, `highway-acceleration`, `can-spoof-attack`, `ecu-dropout` |
| `POST /api/v1/decode`                    | `{ dbcText?, frames }` → decoded signals, anomalies, PPS deltas          |
| `GET /api/v1/stream?scenario=&once=true` | SSE replay of one scenario; `?limit=n` bounds it                         |

With the API running (`pnpm run dev` in another terminal), from Windows
PowerShell — use `curl.exe` (bare `curl` is the `Invoke-WebRequest` alias
and rejects curl flags) and the `--%` stop-parsing token, without which
PowerShell 5.1 strips the inner double quotes from the JSON body:

```powershell
curl.exe -s http://localhost:3001/api/v1/scenarios
curl.exe --% -s -X POST http://localhost:3001/api/v1/decode -H "content-type: application/json" -d "{\"frames\":[{\"id\":256,\"data\":[21,34,74,38,246,86,105,0],\"timestampMs\":1000}]}"
curl.exe -sN "http://localhost:3001/api/v1/stream?scenario=can-spoof-attack&once=true"
```

Bash equivalent: the same commands with `curl` (no `.exe`, no `--%`) and
single-quoted JSON / URL args.

## Signal pipeline

1. `parseDbc` reads the Vector subset: `BU_`, `BO_`, `SG_`, `@0`/`@1`, `+`/`-`,
   scale, offset, range and unit; everything else is ignored on purpose.
2. `decodeSignals` extracts 1–64 bit Intel and Motorola fields with `BigInt`, so a
   64-bit odometer is never truncated to 32 bits, and applies two's complement.
3. `AnomalyWatchdog` raises `CRC_MISMATCH`, `COUNTER_JUMP`, `ECU_TIMEOUT` and
   `SLEW_EXCEEDED` from the frame stream and the clock.
4. `createFrameDelta` + `encodePpsDelta` turn every frame into a delta document:
   `@telemetry` followed by `key:type:value` lines, unchanged keys dropped.

## Shared golden vectors

`tests/fixtures/can_vectors.json` is the single source of truth for the TypeScript
`packages/can-core` and the C++17 `native/tests/test_can_decoder.cpp`. It holds the
DBC, decoded Intel/Motorola frames, a CRC-8-spoofed frame, counter-jump and
slew-exceeded sequences, and the expected decoded values and PPS delta documents, so
both languages assert bit-exact parity on the same bytes.

## Native companion

`native/` is recorded in `docs/adr/002-qnx-native-companion-layout.md`; the walkthrough
is in `docs/CODELAB.md` and the open hardware work in `HUMAN_WORK_LIST.md`.

Run from the repository root. On Windows PowerShell on this machine `cmake`
and `ctest` are not on PATH (verified 2026-12-09: `Get-Command cmake` finds
nothing), so use the VS2022 binaries by full path. The Visual Studio
generator is multi-config, so `-DCMAKE_BUILD_TYPE=Release` is ignored
(CMake warns `Manually-specified variables were not used:
CMAKE_BUILD_TYPE`) — pin the generator with `-G` instead and select
Release at build/test time with `--config Release` / `-C Release`. The
last command needs `drivepulse.dbc` first, so the fence writes it from
the shared fixture before decoding:

```powershell
$cmake = 'C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
$ctest = 'C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\ctest.exe'
& $cmake -S native -B native/build -G "Visual Studio 17 2022"   # configure the host build
& $cmake --build native/build --config Release                 # build can_core, CLI and tests
& $ctest --test-dir native/build -C Release --output-on-failure # run the parity suite
$fixture = Get-Content tests\fixtures\can_vectors.json -Raw | ConvertFrom-Json
Set-Content -Path drivepulse.dbc -Value $fixture.dbc -NoNewline -Encoding ascii
& .\native\build\Release\host_can_cli.exe --dbc drivepulse.dbc --id 0x100 15 22 4a 26 f6 56 69 00  # decode one frame
```

Expected CTest headline: `100% tests passed, 0 tests failed out of 4`
(`can_decoder_parity`, `replay_parser`, `replay_session`, `replay_expected_output`).

On a machine with the QNX SDP 8.0 (Linux/macOS):

```sh
source ~/qnx800/qnxsdp-env.sh
native/scripts/build_qnx8.sh aarch64le   # cross build qnx_pps_daemon
native/scripts/run_qemu.sh qnx8.img native/build-qnx8-aarch64le/qnx_pps_daemon
```

The daemon reads `/dev/can0`, decodes with the same core, publishes deltas to
`/pps/drivepulse/telemetry` and announces anomalies with `slog2f`. It needs a DBC
on the target; write one from the shared fixture (see `docs/CODELAB.md`, step 5).

## Replay mode (for QEMU, no CAN hardware)

A QEMU VM has no `/dev/can0`, so `qnx_pps_daemon` can read frames from a text file
instead: `qnx_pps_daemon [drivepulse.dbc] [--replay frames.txt]`. Without `--replay`
it behaves as before. With it, each frame goes through the same decode, watchdog,
PPS write and `slog2f` path, the daemon sleeps the file's real delays (in chunks of
at most 20 ms, ticking the watchdog after each chunk, like its main loop), prints
the same text as the host CLI, then prints `replay done: ...` and exits 0.

One line per frame: `delay_ms id data_hex`, for example `20 0x123 0011223344556677`.
`id` is hex with or without `0x`, `data_hex` is 2 to 16 hex characters (1 to 8 bytes),
blank lines and lines starting with `#` are ignored. A bad line is reported with its
line number and nothing is replayed.

Files in `native/replay/`: `drivepulse.dbc` (the fixture DBC, byte for byte),
`drivepulse-demo.txt` (60 `DRIVE_STATUS` frames at 20 ms: normal driving with exactly
one `CRC_MISMATCH`, one `COUNTER_JUMP`, one 200 ms silence that raises `ECU_TIMEOUT`,
and one `SLEW_EXCEEDED` step) and `drivepulse-demo.expected.txt` (the host output for
that replay). `python tools/make_replay.py` regenerates the first two.

Output per frame, then a `timeout` line for a silence and a final summary:

```
frame 21 id=0x100 crc=bad anomalies=CRC_MISMATCH
  VehicleSpeed=92.250
  ...
timeout id=0x100 anomalies=ECU_TIMEOUT
replay done: 60 frames, 4 anomaly events
```

The host CLI uses a simulated clock (no sleeping), so its output is deterministic.
The output carries no clock values, so a real-time run on the target should match
the same file. Host, verified by the commands in the section above (PowerShell, from
the repository root, after the build step):

```powershell
& .\native\build\Release\host_can_cli.exe --replay native\replay\drivepulse-demo.txt --dbc native\replay\drivepulse.dbc
& $ctest --test-dir native/build -C Release -R replay --output-on-failure   # parser, session and expected-output tests
```

QNX: the replay **ran on QNX 8.0 under QEMU** (`docs/evidence/QNX_RUN.md`) and printed exactly
the expected file; the daemon builds with the QNX SDP 8.0.6 (`docs/evidence/QNX_BUILD.md`).
To repeat it on a target, with
`qnx_pps_daemon`, `drivepulse.dbc` and `drivepulse-demo.txt` copied over (the
SDP 8.0.6 QEMU quickstart image lists no PPS service in its build manifests, so write
the PPS lines to a file):

```sh
qnx_pps_daemon drivepulse.dbc --replay drivepulse-demo.txt --pps-path /tmp/telemetry.pps > replay.out
diff replay.out drivepulse-demo.expected.txt && echo REPLAY MATCHES
```

## Layout

```
packages/can-core/src/   models, dbcParser, frameDecoder, anomalyWatchdog, ppsCodec (barrel index.ts)
apps/api/src/            config, lib/{logger,errors}, domain/telemetryService,
                         infrastructure/{scenarioReplaySource,ppsFileSink},
                         api/routes/telemetry, app.ts, index.ts
apps/web/src/            features/cockpit/{DigitalCockpit,useTelemetryStream} + test
native/                  core/{can_dbc_decoder,replay_parser}.{hpp,cpp}, core/replay_session.hpp,
                         platform/{host,qnx8}, tests, replay (demo frames + expected output), cmake, scripts
tools/                   make_replay.py (demo replay generator), check_motorola.py (independent @0 check)
tests/fixtures/          the shared golden CAN vectors
```

Every command in this README runs from the repository root unless it names `native/`.
