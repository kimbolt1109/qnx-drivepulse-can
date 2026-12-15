# TREE.md — annotated file tree

Verify order: `setup` → `build` → `lint` → `test` (`apps/api` and `apps/web` need
`packages/can-core/dist`, and the native test needs the shared fixture).
Generated artifacts are omitted: `node_modules/`, per-package `dist/`, `native/build/`.

```
qnx-drivepulse-can/
├── .env.example                              # every env var the code reads, one comment each
├── .gitignore                                # ignores .env, node_modules/, dist/, build output
├── .prettierignore                           # keeps prettier off generated files
├── .prettierrc.json                          # the only prettier config
├── HUMAN_WORK_LIST.md                        # qcc/QEMU/Pi 5 PPS checks, video, Devpost
├── LICENSE                                   # MIT
├── README.md                                 # product, routes, pipeline, native build
├── TREE.md                                   # this annotated tree
├── eslint.config.js                          # the only ESLint flat config
├── package.json                              # root: six standard scripts, all devDependencies
├── pnpm-lock.yaml                            # pnpm lockfile (generated, committed)
├── pnpm-workspace.yaml                       # apps/* and packages/* workspace globs
├── tsconfig.base.json                        # strict flags every package tsconfig extends
├── apps/
│   ├── api/
│   │   ├── package.json                      # @drivepulse/api, depends on @drivepulse/can-core
│   │   ├── tsconfig.build.json               # emit config: outDir dist, rootDir src
│   │   ├── tsconfig.json                     # type-check config, @/ -> src/ for tests
│   │   ├── vitest.config.ts                  # resolves the @/ alias
│   │   ├── src/
│   │   │   ├── config.test.ts                # colocated tests for loadConfig
│   │   │   ├── config.ts                     # loadConfig(): the only process.env reader
│   │   │   ├── api/routes/telemetry.ts       # health, scenarios, decode, SSE stream
│   │   │   ├── domain/telemetryService.ts     # CanSourcePort, PpsSinkPort, decode + replay
│   │   │   ├── infrastructure/ppsFileSink.test.ts # memory cap, file append and clear
│   │   │   ├── infrastructure/ppsFileSink.ts  # PpsSinkPort to memory and an optional file
│   │   │   ├── infrastructure/scenarioReplaySource.ts # four scenarios + CRC-8 packed frames
│   │   │   ├── lib/errors.ts                 # AppError, NotFoundError, ValidationError
│   │   │   ├── lib/logger.ts                 # LogLevel + the shared Logger
│   │   │   ├── app.ts                        # createApp(): node:http factory + CORS
│   │   │   └── index.ts                      # entrypoint: wires config, source, sink, server
│   │   └── tests/integration/telemetry.test.ts # boots createApp() on port 0, all four routes
│   └── web/
│       ├── index.html                        # cockpit mount point
│       ├── package.json                      # @drivepulse/web (React + Vite)
│       ├── tsconfig.json                     # DOM + strict flags, @/ -> src/
│       ├── tsconfig.node.json                # type-checks vite.config.ts
│       ├── vite.config.ts                    # @/ alias, CJS pre-bundle, Vitest jsdom
│       └── src/
│           ├── App.tsx                        # renders the cockpit
│           ├── config.ts                      # loadConfig(): the only import.meta.env reader
│           ├── main.tsx                       # React root
│           ├── vite-env.d.ts                  # VITE_API_BASE_URL / APP_API_BASE_URL types
│           ├── features/cockpit/DigitalCockpit.tsx      # gauges, hex inspector, PPS viewer
│           ├── features/cockpit/useTelemetryStream.test.ts # SSE driver, fallback driver
│           ├── features/cockpit/useTelemetryStream.ts   # SSE driver, local replay, API-down fallback
│           ├── features/cockpit/DigitalCockpit.test.tsx # gauges, spoof alert, PPS panel
│           └── test/
│               ├── fakeEventSource.ts         # scriptable EventSource for jsdom tests
│               └── setup.ts                   # Testing Library cleanup
├── packages/
│   └── can-core/
│       ├── package.json                      # @drivepulse/can-core, main/types point at dist/
│       ├── tsconfig.build.json               # emit config for dist/
│       ├── tsconfig.json                     # type-check config extending tsconfig.base.json
│       └── src/
│           ├── anomalyWatchdog.test.ts        # golden sequences + per-rule unit tests
│           ├── anomalyWatchdog.ts             # CRC, counter, timeout and slew detection
│           ├── dbcParser.test.ts             # DBC parsing, validation and rejections
│           ├── dbcParser.ts                  # Vector DBC subset parser
│           ├── errors.ts                     # CanCoreError, ValidationError, DecodeError
│           ├── frameDecoder.test.ts           # fixture parity + bit-exact extraction
│           ├── frameDecoder.ts                # Intel/Motorola BigInt extraction + CRC-8
│           ├── models.ts                     # frames, DBC, decoded signals, anomalies, PPS
│           ├── ppsCodec.test.ts              # PPS wire round-trip and delta diffing
│           ├── ppsCodec.ts                    # QNX PPS delta serializer and parser
│           └── index.ts                      # the package's ONLY barrel
├── native/
│   ├── CMakeLists.txt                        # C++17, /W4, can_core, CLI, CTest parity test
│   ├── Makefile.qnx                          # host + QNX cross build shortcuts
│   ├── cmake/qnx8-toolchain.cmake            # SDP 8.0 aarch64le cross toolchain
│   ├── core/can_dbc_decoder.hpp              # C++17 mirror of the can-core API
│   ├── core/can_dbc_decoder.cpp              # DBC parsing, bit extraction, CRC, watchdog, PPS
│   ├── platform/host/host_can_cli.cpp         # portable CLI: JSON + PPS for one frame
│   ├── platform/qnx8/qnx_pps_daemon.cpp       # /dev/can0 -> /pps/drivepulse/telemetry + slog2f
│   ├── scripts/build_qnx8.sh                 # cross build recipe
│   ├── scripts/run_qemu.sh                   # QNX 8.0 QEMU boot recipe
│   └── tests/
│       ├── mini_json.hpp                     # tiny JSON reader for the fixture
│       └── test_can_decoder.cpp              # CTest bit-exact parity with the TypeScript suite
├── docs/
│   ├── CODELAB.md                            # 20-minute walkthrough of the whole pipeline
│   └── adr/
│       ├── 001-record-architecture-decisions.md
│       └── 002-qnx-native-companion-layout.md # why the C++ mirror and the shared fixture
└── tests/
    └── fixtures/can_vectors.json             # shared golden CAN vectors for TS and C++
```
