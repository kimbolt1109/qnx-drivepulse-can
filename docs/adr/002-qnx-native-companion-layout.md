# 002. QNX native companion layout

Date: 2026-12-04
Status: accepted

## Context

DrivePulse is a QNX 8.0 automotive cockpit. The hackathon judges reward a real
QNX target, but the product also needs a web cockpit, an HTTP replay API and a test
suite that runs on this laptop. Two independent decoders would drift: a cockpit that
shows 87.25 km/h while the QNX daemon writes 87.24 to `/pps` is a safety bug.

The decoder is the part that must be identical across languages: DBC bit extraction
(Intel `@1` and Motorola `@0`), SAE J1850 CRC-8, the rolling-counter timeout and
slew watchdog, and the PPS delta wire form.

## Decision

1. `packages/can-core` is the reference implementation and its public API is one
   barrel (`src/index.ts`).
2. `native/core/can_dbc_decoder.{hpp,cpp}` is a C++17 mirror of that package with
   the same function shapes (`parse_dbc`, `decode_signals`, `compute_crc8`,
   `AnomalyWatchdog`, `encode_pps_delta`) and the same wire output, byte for byte.
3. Parity is enforced by `tests/fixtures/can_vectors.json`, which both
   `packages/can-core/src/frameDecoder.test.ts` and `native/tests/test_can_decoder.cpp`
   read. The C++ test gets the path through the `CAN_VECTORS_PATH` compile definition
   fed by the `CAN_VECTORS_PATH` CMake cache variable.
4. `native/platform/qnx8/qnx_pps_daemon.cpp` is the only file that includes QNX
   headers, guarded by `#if defined(__QNXNTO__)`. On other hosts it compiles to a
   stub that explains the missing toolchain, so `native/` always builds.
5. `native/platform/host/host_can_cli.cpp` exposes the same core to a laptop shell,
   so the decoder is demonstrable without QNX hardware.

## Consequences

The parity test is the contract: changing a bit position, the CRC parameters or the
PPS formatting in one language fails the other until both change. The cost is a
deliberate duplicate of roughly 450 lines of decoding logic, kept honest by the
shared fixture. The web app duplicates a small offline scenario generator instead of
importing the API (apps never import apps); the DBC shape is the same in both, and
the ADR 001 rules are unchanged.
