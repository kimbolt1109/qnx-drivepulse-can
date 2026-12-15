import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { AnomalyWatchdog, DEFAULT_WATCHDOG_CONFIG, type WatchdogConfig } from "./anomalyWatchdog";
import { findMessage, parseDbc } from "./dbcParser";
import { computeSaeJ1850Crc8, decodeSignals } from "./frameDecoder";
import type { CanAnomaly, CanFrame, DbcDatabase } from "./models";

interface Step {
  readonly type: "frame" | "tick";
  readonly id?: number;
  readonly data?: readonly number[];
  readonly timestampMs: number;
}

interface WatchdogFixture {
  readonly dbc: string;
  readonly watchdog: {
    readonly config: WatchdogConfig;
    readonly cases: readonly {
      readonly name: string;
      readonly steps: readonly Step[];
      readonly expect: readonly string[];
    }[];
  };
}

function loadFixture(): WatchdogFixture {
  const candidates = [
    resolve(process.cwd(), "../../tests/fixtures/can_vectors.json"),
    resolve(process.cwd(), "tests/fixtures/can_vectors.json"),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error(`can_vectors.json not found; looked in ${candidates.join(", ")}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as WatchdogFixture;
}

const fixture = loadFixture();
const database: DbcDatabase = parseDbc(fixture.dbc);

function messageFor(id: number) {
  const message = findMessage(database, id);
  if (message === undefined) {
    throw new Error(`fixture DBC has no message ${id}`);
  }
  return message;
}

function observeFrame(watchdog: AnomalyWatchdog, frame: CanFrame): CanAnomaly[] {
  const message = messageFor(frame.id);
  const decoded = decodeSignals(message, frame);
  const crcSignal = message.signals.find((signal) => signal.name === "Crc8");
  const crcValid =
    crcSignal === undefined ||
    frame.data[crcSignal.startBit / 8] ===
      computeSaeJ1850Crc8(frame.data.slice(0, crcSignal.startBit / 8));
  return watchdog.observe({
    messageId: frame.id,
    timestampMs: frame.timestampMs ?? 0,
    crcValid,
    counter: decoded.find((signal) => signal.name === "RollingCounter")?.rawValue ?? null,
    values: Object.fromEntries(decoded.map((signal) => [signal.name, signal.value])),
  });
}

describe("AnomalyWatchdog golden vectors", () => {
  for (const testCase of fixture.watchdog.cases) {
    it(testCase.name, () => {
      const watchdog = new AnomalyWatchdog(fixture.watchdog.config);
      const codes: string[] = [];
      for (const step of testCase.steps) {
        if (step.type === "tick") {
          codes.push(...watchdog.tick(step.timestampMs).map((anomaly) => anomaly.code));
          continue;
        }
        if (step.id === undefined || step.data === undefined) {
          throw new Error(`frame step needs an id and data: ${testCase.name}`);
        }
        const frame: CanFrame = { id: step.id, data: step.data, timestampMs: step.timestampMs };
        codes.push(...observeFrame(watchdog, frame).map((anomaly) => anomaly.code));
      }

      expect(codes).toEqual([...testCase.expect]);
    });
  }
});

describe("AnomalyWatchdog", () => {
  it("flags a counter jump after a skipped step", () => {
    const watchdog = new AnomalyWatchdog({ maxCounterJump: 1 });

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 3, values: {} });
    const anomalies = watchdog.observe({
      messageId: 256,
      timestampMs: 20,
      crcValid: true,
      counter: 6,
      values: {},
    });

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual(["COUNTER_JUMP"]);
    expect(anomalies[0]?.detail).toContain("skipped 2 step(s)");
  });

  it("accepts a one-step counter increment", () => {
    const watchdog = new AnomalyWatchdog({ maxCounterJump: 1 });

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 3, values: {} });

    expect(
      watchdog.observe({ messageId: 256, timestampMs: 20, crcValid: true, counter: 4, values: {} }),
    ).toEqual([]);
  });

  it("flags a frozen counter", () => {
    const watchdog = new AnomalyWatchdog();

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 7, values: {} });
    const anomalies = watchdog.observe({
      messageId: 256,
      timestampMs: 20,
      crcValid: true,
      counter: 7,
      values: {},
    });

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual(["COUNTER_JUMP"]);
  });

  it("flags a spoofed CRC byte", () => {
    const watchdog = new AnomalyWatchdog();

    const anomalies = watchdog.observe({
      messageId: 256,
      timestampMs: 0,
      crcValid: false,
      counter: 1,
      values: {},
    });

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual(["CRC_MISMATCH"]);
  });

  it("flags an implausible slew rate only for the watched signals", () => {
    const watchdog = new AnomalyWatchdog({ maxSlewPerMs: 2.5, slewSignals: ["VehicleSpeed"] });

    watchdog.observe({
      messageId: 256,
      timestampMs: 0,
      crcValid: true,
      counter: 1,
      values: { VehicleSpeed: 0, EngineRpm: 0 },
    });
    const anomalies = watchdog.observe({
      messageId: 256,
      timestampMs: 20,
      crcValid: true,
      counter: 2,
      values: { VehicleSpeed: 150, EngineRpm: 4000 },
    });

    expect(anomalies.map((anomaly) => anomaly.code)).toEqual(["SLEW_EXCEEDED"]);
    expect(anomalies[0]?.signal).toBe("VehicleSpeed");
  });

  it("does not flag a slew on an unwatched signal", () => {
    const watchdog = new AnomalyWatchdog({ maxSlewPerMs: 1, slewSignals: ["VehicleSpeed"] });

    watchdog.observe({
      messageId: 256,
      timestampMs: 0,
      crcValid: true,
      counter: 1,
      values: { EngineRpm: 0 },
    });

    expect(
      watchdog.observe({
        messageId: 256,
        timestampMs: 20,
        crcValid: true,
        counter: 2,
        values: { EngineRpm: 8000 },
      }),
    ).toEqual([]);
  });

  it("ignores a slew when the previous frame is missing the signal", () => {
    const watchdog = new AnomalyWatchdog({ maxSlewPerMs: 0.1, slewSignals: ["VehicleSpeed"] });

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 1, values: {} });

    expect(
      watchdog.observe({
        messageId: 256,
        timestampMs: 20,
        crcValid: true,
        counter: 2,
        values: { VehicleSpeed: 100 },
      }),
    ).toEqual([]);
  });

  it("times out an ECU once and reports nothing on the next tick", () => {
    const watchdog = new AnomalyWatchdog({ expectedPeriodMs: 20, timeoutFactor: 3 });

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 1, values: {} });

    expect(watchdog.tick(50)).toEqual([]);
    expect(watchdog.tick(80).map((anomaly) => anomaly.code)).toEqual(["ECU_TIMEOUT"]);
    expect(watchdog.tick(400)).toEqual([]);
  });

  it("clears the timeout announcement when the ECU comes back", () => {
    const watchdog = new AnomalyWatchdog({ expectedPeriodMs: 20, timeoutFactor: 3 });

    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 1, values: {} });
    expect(watchdog.tick(80)).toHaveLength(1);
    watchdog.observe({ messageId: 256, timestampMs: 90, crcValid: true, counter: 2, values: {} });

    expect(watchdog.tick(200)).toHaveLength(1);
  });

  it("forgets every ECU on reset", () => {
    const watchdog = new AnomalyWatchdog({ expectedPeriodMs: 20, timeoutFactor: 3 });
    watchdog.observe({ messageId: 256, timestampMs: 0, crcValid: true, counter: 1, values: {} });
    watchdog.reset();

    expect(watchdog.tick(500)).toEqual([]);
  });

  it("validates the tuning knobs", () => {
    expect(() => new AnomalyWatchdog({ expectedPeriodMs: 0 })).toThrow(/expectedPeriodMs/);
    expect(() => new AnomalyWatchdog({ timeoutFactor: 0 })).toThrow(/timeoutFactor/);
    expect(() => new AnomalyWatchdog({ maxCounterJump: -1 })).toThrow(/maxCounterJump/);
    expect(() => new AnomalyWatchdog({ maxSlewPerMs: 0 })).toThrow(/maxSlewPerMs/);
    expect(DEFAULT_WATCHDOG_CONFIG.expectedPeriodMs).toBeGreaterThan(0);
  });
});
