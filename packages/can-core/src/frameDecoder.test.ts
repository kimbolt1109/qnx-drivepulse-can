import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { AnomalyWatchdog, type WatchdogConfig } from "./anomalyWatchdog";
import { findMessage, parseDbc } from "./dbcParser";
import { DecodeError, ValidationError } from "./errors";
import {
  computeSaeJ1850Crc8,
  decodeSignals,
  extractRawSignal,
  signalBitPositions,
} from "./frameDecoder";
import type { CanAnomalyCode, CanFrame, DbcDatabase } from "./models";
import { createFrameDelta, encodePpsDelta } from "./ppsCodec";

interface FixtureCase {
  readonly name: string;
  readonly priorFrames: readonly CanFrame[];
  readonly frame: CanFrame;
  readonly expect: {
    readonly crcValid: boolean;
    readonly anomalies: readonly CanAnomalyCode[];
    readonly signals: Readonly<Record<string, number>>;
    readonly ppsText: string;
  };
}

interface Fixture {
  readonly dbc: string;
  readonly meta: { readonly channel: string };
  readonly cases: readonly FixtureCase[];
}

function loadFixture(): Fixture {
  const candidates = [
    resolve(process.cwd(), "../../tests/fixtures/can_vectors.json"),
    resolve(process.cwd(), "tests/fixtures/can_vectors.json"),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (path === undefined) {
    throw new Error(`can_vectors.json not found; looked in ${candidates.join(", ")}`);
  }
  return JSON.parse(readFileSync(path, "utf8")) as Fixture;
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

function counterOf(frame: CanFrame): number | null {
  const message = messageFor(frame.id);
  const decoded = decodeSignals(message, frame);
  return decoded.find((signal) => signal.name === "RollingCounter")?.rawValue ?? null;
}

function isCrcValid(frame: CanFrame): boolean {
  const message = messageFor(frame.id);
  if (message.signals.every((signal) => signal.name !== "Crc8")) {
    return true;
  }
  const crcIndex = (message.signals.find((signal) => signal.name === "Crc8")?.startBit ?? 0) / 8;
  return frame.data[crcIndex] === computeSaeJ1850Crc8(frame.data.slice(0, crcIndex));
}

const watchdogConfig: WatchdogConfig = {
  expectedPeriodMs: 20,
  timeoutFactor: 3,
  maxCounterJump: 1,
  maxSlewPerMs: 2.5,
  slewSignals: ["VehicleSpeed"],
};

function observationOf(frame: CanFrame) {
  return {
    messageId: frame.id,
    timestampMs: frame.timestampMs ?? 0,
    crcValid: isCrcValid(frame),
    counter: counterOf(frame),
    values: Object.fromEntries(
      decodeSignals(messageFor(frame.id), frame).map((signal) => [signal.name, signal.value]),
    ),
  };
}

function anomaliesFor(testCase: FixtureCase) {
  const watchdog = new AnomalyWatchdog(watchdogConfig);
  for (const prior of testCase.priorFrames) {
    watchdog.observe(observationOf(prior));
  }
  return watchdog.observe(observationOf(testCase.frame));
}

describe("computeSaeJ1850Crc8", () => {
  it("matches the SAE J1850 check value 0x4B for the ASCII digits 1-9", () => {
    const digits = [...Buffer.from("123456789", "ascii")];

    expect(computeSaeJ1850Crc8(digits)).toBe(0x4b);
  });

  it("is sensitive to a single flipped bit", () => {
    const clean = [0x15, 0x22, 0x4a, 0x26, 0xf6, 0x56];
    const spoiled = [0x15, 0x22, 0x4a, 0x26, 0xf6, 0x57];

    expect(computeSaeJ1850Crc8(clean)).not.toBe(computeSaeJ1850Crc8(spoiled));
  });
});

describe("Motorola (@0) decoding follows standard Vector DBC semantics", () => {
  const FRAME_DATA = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0];

  function parseSignal(signalLine: string) {
    const parsed = parseDbc(`BU_: ENGINE

BO_ 1 STD: 8 ENGINE
 ${signalLine}
`);
    const signal = findMessage(parsed, 1)?.signals[0];
    if (signal === undefined) {
      throw new Error(`no signal parsed from "${signalLine}"`);
    }
    return signal;
  }

  function decodeRaw(signalLine: string, data: readonly number[] = FRAME_DATA): bigint {
    return extractRawSignal({ id: 1, data: [...data] }, parseSignal(signalLine));
  }

  it("reads 7|16@0+ as bytes 0-1 and decodes 12 34 as 0x1234", () => {
    expect(decodeRaw('SG_ Speed16 : 7|16@0+ (1,0) [0|65535] "" BRAKE')).toBe(0x1234n);
  });

  it("reads 23|8@0+ as byte 2 and decodes it as 0x56", () => {
    expect(decodeRaw('SG_ Byte2 : 23|8@0+ (1,0) [0|255] "" BRAKE')).toBe(0x56n);
  });

  it("walks the sawtooth from the low bits of one byte into the next byte", () => {
    const wrap = 'SG_ Wrap12 : 3|12@0+ (1,0) [0|4095] "" BRAKE';

    // Bits 3..0 of byte 0 (0x2) followed by all of byte 1 (0x34).
    expect(signalBitPositions(parseSignal(wrap))).toEqual([
      3, 2, 1, 0, 15, 14, 13, 12, 11, 10, 9, 8,
    ]);
    expect(decodeRaw(wrap)).toBe(0x234n);
  });

  it("sign-extends a 16-bit @0- signal that starts at the byte 0 MSB", () => {
    const signed = 'SG_ Signed16 : 7|16@0- (1,0) [-32768|32767] "" BRAKE';

    expect(decodeRaw(signed, [0xff, 0x38])).toBe(-200n);
  });

  it("rejects a start bit that is only valid under the old non-standard numbering", () => {
    // Standard Motorola 56|8@0+ starts at bit 0 of byte 7 and would spill into byte 8.
    expect(() => parseSignal('SG_ Late : 56|8@0+ (1,0) [0|255] "" BRAKE')).toThrow(ValidationError);
  });
});

describe("decodeSignals", () => {
  for (const testCase of fixture.cases) {
    it(`matches the shared golden vectors: ${testCase.name}`, () => {
      const decoded = decodeSignals(messageFor(testCase.frame.id), testCase.frame);
      const values = Object.fromEntries(decoded.map((signal) => [signal.name, signal.value]));

      expect(values).toEqual(testCase.expect.signals);
      expect(isCrcValid(testCase.frame)).toBe(testCase.expect.crcValid);
    });

    it(`detects the expected anomalies: ${testCase.name}`, () => {
      expect(anomaliesFor(testCase).map((anomaly) => anomaly.code)).toEqual(
        testCase.expect.anomalies,
      );
    });

    it(`serializes the expected QNX PPS delta: ${testCase.name}`, () => {
      const decoded = decodeSignals(messageFor(testCase.frame.id), testCase.frame);
      const delta = createFrameDelta({
        messageId: testCase.frame.id,
        timestampMs: testCase.frame.timestampMs ?? 0,
        crcValid: isCrcValid(testCase.frame),
        signals: decoded,
        anomalies: anomaliesFor(testCase),
      });

      expect(delta.channel).toBe(fixture.meta.channel);
      expect(encodePpsDelta(delta)).toBe(testCase.expect.ppsText);
    });
  }

  it("extracts a 64-bit signal without truncating it to 32 bits", () => {
    const message = messageFor(768);
    const signal = message.signals[0];
    if (signal === undefined) {
      throw new Error("POWERTRAIN_LONG has no signal");
    }
    const frame: CanFrame = {
      id: 768,
      data: [0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x00, 0x00],
    };

    expect(extractRawSignal(frame, signal)).toBe(2199023255551n);
  });

  it("rejects a frame shorter than the message needs", () => {
    const message = messageFor(256);

    expect(() => decodeSignals(message, { id: 256, data: [0x00, 0x01] })).toThrow(DecodeError);
  });

  it("rejects a frame whose id does not match the message", () => {
    const message = messageFor(256);

    expect(() => decodeSignals(message, { id: 256, data: [] })).toThrow(DecodeError);
    expect(() => decodeSignals(message, { id: 512, data: [] })).toThrow(/does not match/);
  });
});
