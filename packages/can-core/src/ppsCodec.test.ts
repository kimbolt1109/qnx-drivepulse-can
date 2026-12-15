import { describe, expect, it } from "vitest";

import { ValidationError } from "./errors";
import type { PpsEntry } from "./models";
import {
  createPpsDelta,
  diffPpsEntries,
  encodePpsDelta,
  formatPpsNumber,
  parsePpsDelta,
} from "./ppsCodec";

describe("formatPpsNumber", () => {
  it("writes whole numbers as integers and everything else with three decimals", () => {
    expect(formatPpsNumber(1000)).toBe("1000");
    expect(formatPpsNumber(87.25)).toBe("87.250");
    expect(formatPpsNumber(-0.5)).toBe("-0.500");
  });

  it("rejects non-finite numbers", () => {
    expect(() => formatPpsNumber(Number.NaN)).toThrow(ValidationError);
    expect(() => formatPpsNumber(Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });
});

describe("encodePpsDelta", () => {
  it("writes the QNX PPS @channel header and key:type:value lines", () => {
    const document = createPpsDelta("telemetry", [
      { key: "ts", kind: "number", value: 1000 },
      { key: "VehicleSpeed", kind: "number", value: 87.25 },
      { key: "AbsActive", kind: "boolean", value: true },
      { key: "gearName", kind: "string", value: "drive" },
    ]);

    expect(encodePpsDelta(document)).toBe(
      "@telemetry\nts:n:1000\nVehicleSpeed:n:87.250\nAbsActive:b:true\ngearName::drive",
    );
  });

  it("writes strings with an empty type, as the real PPS service does", () => {
    const document = createPpsDelta("telemetry", [
      { key: "anomalies", kind: "string", value: "CRC_MISMATCH" },
      { key: "quiet", kind: "string", value: "" },
    ]);

    expect(encodePpsDelta(document)).toBe("@telemetry\nanomalies::CRC_MISMATCH\nquiet::");
  });

  it("rejects a values whose type does not match the declared kind", () => {
    const document = createPpsDelta("telemetry", [
      { key: "VehicleSpeed", kind: "number", value: "fast" },
    ]);

    expect(() => encodePpsDelta(document)).toThrow(/is a number but carries/);
  });
});

describe("parsePpsDelta", () => {
  it("round-trips an encoded document", () => {
    const document = createPpsDelta("telemetry", [
      { key: "ts", kind: "number", value: 1000 },
      { key: "VehicleSpeed", kind: "number", value: 87.25 },
      { key: "crcValid", kind: "boolean", value: false },
      { key: "anomalies", kind: "string", value: "CRC_MISMATCH,COUNTER_JUMP" },
    ]);

    expect(parsePpsDelta(encodePpsDelta(document))).toEqual(document);
  });

  it("keeps colons inside string values", () => {
    const parsed = parsePpsDelta("@telemetry\ntrace::can0:replay");

    expect(parsed.entries).toEqual([{ key: "trace", kind: "string", value: "can0:replay" }]);
  });

  it("reads an empty string value", () => {
    const parsed = parsePpsDelta("@telemetry\nanomalies::");

    expect(parsed.entries).toEqual([{ key: "anomalies", kind: "string", value: "" }]);
  });

  it("no longer accepts the invented :s: string type", () => {
    expect(() => parsePpsDelta("@telemetry\ntrace:s:can0")).toThrow(/unknown type "s"/);
  });

  it("rejects a document without a channel header", () => {
    expect(() => parsePpsDelta("ts:n:1000")).toThrow(/@channel/);
  });

  it("rejects a line that is not key:type:value", () => {
    expect(() => parsePpsDelta("@telemetry\nbroken-line")).toThrow(/key:type:value/);
  });

  it("rejects an unknown value type", () => {
    expect(() => parsePpsDelta("@telemetry\nts:x:1000")).toThrow(/unknown type/);
  });

  it("rejects a number that is not numeric", () => {
    expect(() => parsePpsDelta("@telemetry\nts:n:soon")).toThrow(/non-numeric/);
  });
});

describe("diffPpsEntries", () => {
  const previous: readonly PpsEntry[] = [
    { key: "ts", kind: "number", value: 1000 },
    { key: "VehicleSpeed", kind: "number", value: 87.25 },
    { key: "anomalies", kind: "string", value: "" },
  ];

  it("keeps only the keys whose value changed", () => {
    const next: readonly PpsEntry[] = [
      { key: "ts", kind: "number", value: 1020 },
      { key: "VehicleSpeed", kind: "number", value: 87.25 },
      { key: "anomalies", kind: "string", value: "" },
    ];

    expect(diffPpsEntries(previous, next)).toEqual([{ key: "ts", kind: "number", value: 1020 }]);
  });

  it("keeps a brand new key", () => {
    const next: readonly PpsEntry[] = [
      { key: "Gear", kind: "number", value: 3 },
      { key: "anomalies", kind: "string", value: "CRC_MISMATCH" },
    ];

    expect(diffPpsEntries(previous, next)).toHaveLength(2);
  });
});
