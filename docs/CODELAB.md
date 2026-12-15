# Codelab: from a spoofed CAN frame to a QNX PPS delta

Goal: prove, on this laptop, that one forged CAN frame raises a red cockpit alert
and that the same bytes produce the same QNX PPS delta in TypeScript and C++17.

Time: ~20 minutes.

## 1. Reproduce the whole workspace (5 min)

```powershell
pnpm run setup
pnpm run build
pnpm run lint
pnpm run test
```

Expected: `pnpm run test` runs the can-core suite (65 tests), the API suite
(32 tests) and the web suite (15 tests), all green.

## 2. Decode a healthy frame (3 min)

```powershell
pnpm --filter @drivepulse/api dev
```

That command blocks, so run the request in a second terminal. In Windows
PowerShell use `curl.exe` (bare `curl` is the `Invoke-WebRequest` alias)
and the `--%` stop-parsing token, without which PowerShell 5.1 strips the
inner double quotes from the JSON body (bash: the same line with `curl`,
no `--%`, and single-quoted JSON):

```powershell
curl.exe --% -s -X POST http://localhost:3001/api/v1/decode -H "content-type: application/json" -d "{\"frames\":[{\"id\":256,\"data\":[21,34,74,38,246,86,105,0],\"timestampMs\":1000}]}"
```

`VehicleSpeed` is 87.25 km/h, `EngineRpm` is 2450.5 rpm, `Gear` is 3 and the CRC
byte is valid. The response also carries the PPS delta:

```
@telemetry
ts:n:1000
msgId:n:256
VehicleSpeed:n:87.250
...
```

## 3. Forge one byte and watch the cockpit alarm (4 min)

Change the last-but-one byte from `105` to `150` (the CRC xor `0xFF`) and post the
same body again. Now `crcValid` is `false` and `anomalies[0].code` is `"CRC_MISMATCH"`.

In another shell:

```powershell
pnpm --filter @drivepulse/web dev
```

Open the printed Vite URL, click **CAN spoofing attack**: the cockpit shows the red
`CAN ANOMALY · CRC_MISMATCH` banner while the speed gauge keeps moving. Click
**ECU dropout** for `ECU_TIMEOUT` (the ECU is silent for 420 ms past its 60 ms
window). With no API running the cockpit still works: when the stream cannot be
reached before any frame arrives, it switches to a built-in replay that uses
`@drivepulse/can-core` directly.

## 4. Watch the live SSE feed (2 min)

```powershell
curl.exe -sN "http://localhost:3001/api/v1/stream?scenario=can-spoof-attack&once=true"
```

Every `event: telemetry` line carries the decoded signals, the anomaly codes and
the PPS delta text of that frame. `?limit=5` bounds the replay.

## 5. Prove the C++ mirror agrees (5 min)

On Windows PowerShell on this machine bare `cmake`/`ctest` are not on
PATH, so use the VS2022 full paths below (a VS2022 x64 prompt after
`vcvars64.bat` also resolves the bare names):

```powershell
$cmake = 'C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
$ctest = 'C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\ctest.exe'
& $cmake -S native -B native/build -DCMAKE_BUILD_TYPE=Release
& $cmake --build native/build --config Release
& $ctest --test-dir native/build -C Release --output-on-failure
```

Expected: `can_decoder_parity` passes. It reads the same
`tests/fixtures/can_vectors.json` as the TypeScript suite and asserts bit-exact
decoded values, CRC validity, anomaly codes and the exact PPS delta text.

Finally, decode the same frame from the shell. The repository ships the DBC inside
the shared fixture, so write it out first:

```powershell
$fixture = Get-Content tests\fixtures\can_vectors.json -Raw | ConvertFrom-Json
Set-Content -Path drivepulse.dbc -Value $fixture.dbc -NoNewline -Encoding ascii
& .\native\build\Release\host_can_cli.exe --dbc drivepulse.dbc --id 0x100 15 22 4a 26 f6 56 69 00
```

(The `node -e '...' > drivepulse.dbc` one-liner is the bash equivalent —
in PowerShell 5.1 it loses its inner quotes and writes a 0-byte file,
verified 2026-12-09.)

Its PPS lines match step 2 line for line, except `ts`: the CLI takes no timestamp,
so it prints `ts:n:0` where step 2 sent `timestampMs` 1000.

## 6. What QNX adds (1 min)

On a QNX 8.0 host with SDP 8.0, `native/scripts/build_qnx8.sh aarch64le` cross
builds `qnx_pps_daemon`. The daemon reads `/dev/can0`, decodes with the same core,
publishes deltas to `/pps/drivepulse/telemetry` and logs anomalies through `slog2f`.
That step needs the QNX toolchain and a board; see `HUMAN_WORK_LIST.md`.
