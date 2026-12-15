# DrivePulse on QNX SDP 8.0: build evidence

This page records what was built against the real QNX 8.0 toolchain, how to repeat it, and
what it does not prove. Everything below was produced on 2026-12-15/16 (KST).

## Toolchain

| Item     | Value                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host     | Windows 11 Pro                                                                                                                                           |
| SDK      | QNX Software Development Platform 8.0.6 (GA8.0.6, baseline 8.0 build 141), installed with QNX Software Center 2.0.4 under a myQNX non-commercial licence |
| Compiler | `qcc` driving GCC 12.2.0 (`gcc_ntox86_64_cxx`, `gcc_ntoaarch64le_cxx`)                                                                                   |
| Flags    | `-std=gnu++17 -O2 -Wall -Wextra -Wpedantic -lslog2`                                                                                                      |

## Result

`native/platform/qnx8/qnx_pps_daemon.cpp`, the DBC decoder and the replay parser compile and link
for both targets with zero compiler warnings.

| Target                             | Binary                                       | Size          | ELF header              |
| ---------------------------------- | -------------------------------------------- | ------------- | ----------------------- |
| x86_64 (QNX QEMU image)            | `native/build-qnx8/x86_64/qnx_pps_daemon`    | 146,584 bytes | ELF64, Machine: x86-64  |
| aarch64le (Raspberry Pi 5, i.MX 8) | `native/build-qnx8/aarch64le/qnx_pps_daemon` | 134,360 bytes | ELF64, Machine: AArch64 |

The binary links only QNX system libraries: `libslog2`, `libc++`, `libm`, `libc`, `libgcc_s`.
SHA-256 values are in `SHA256SUMS.txt`; full compiler output and `readelf` headers are in
`build-x86_64.log` and `build-aarch64le.log`. The documented CMake route
(`native/cmake/qnx8-toolchain.cmake`, `-DQNX_ARCH=x86_64`) also builds `qnx_pps_daemon`.

## Repeat it

```bat
call %USERPROFILE%\qnx800\qnxsdp-env.bat
cd native
qcc -Vgcc_ntox86_64_cxx -std=gnu++17 -O2 -Wall -Wextra -Wpedantic -Icore ^
    core\can_dbc_decoder.cpp core\replay_parser.cpp platform\qnx8\qnx_pps_daemon.cpp ^
    -lslog2 -o build-qnx8\x86_64\qnx_pps_daemon
```

Use `-Vgcc_ntoaarch64le_cxx` for the aarch64le target. On a Windows host keep the checkout in a
path without spaces if you build through CMake: the QNX driver mangles absolute source paths
that contain a space.

## What the first real build found

Nothing here had been compiled against real QNX headers before this run:

1. **No PPS in this SDK.** `sys/pps.h` and `libpps` are not in the SDP 8.0.6 target sysroot, and
   QNX Software Center offers no PPS package for this licence (searching its 309 available
   packages for "pps" and "publish" finds nothing relevant). The daemon used to include
   `<sys/pps.h>` and could not build. It now builds the PPS attribute lines with the same
   encoder the parity tests pin to the TypeScript codec (`encode_pps_delta`, minus its
   `@telemetry` channel line) and writes them with `write()`. Consequences: the daemon no longer
   needs libpps; the lines follow the documented PPS grammar (`key:n:1`, `key:b:true`,
   `key::text`) but were not compared byte for byte with libpps output, which is unavailable here;
   `--pps-path <file>` redirects the output on a target that has no PPS service mounted
   (default `/pps/drivepulse/telemetry`).
2. `native/CMakeLists.txt` forced `CMAKE_CXX_EXTENSIONS OFF`, so QNX builds used strict
   `-std=c++17`, which hides `clock_gettime` and the other `__EXT_QNX` APIs. QNX builds now use
   `-std=gnu++17`; host builds stay strict.
3. `native/cmake/qnx8-toolchain.cmake` named compilers that do not exist (`x86_64-g++`,
   `aarch64le-gcc`). It now uses `qcc`/`q++` with `-V<variant>` and the real `ntox86_64-ar` /
   `ntoaarch64-ar`, with the `.exe` suffix on a Windows host.

## What this does and does not prove

- Proven: the daemon source is valid for the QNX 8.0.6 headers and libraries and links for both
  architectures.
- Not proven by this page: behaviour on a QNX target. Runtime evidence, if any, is in `QNX_RUN.md`
  next to this file; if that file does not exist, the daemon has not been run on QNX.
- The 115 TypeScript tests and 4 CTest cases run on the host, not on QNX.
