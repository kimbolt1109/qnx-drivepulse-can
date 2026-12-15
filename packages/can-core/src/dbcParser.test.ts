import { describe, expect, it } from "vitest";

import { findMessage, parseDbc } from "./dbcParser";
import { ValidationError } from "./errors";

const DBC = `VERSION "unit"

BU_: ENGINE BRAKE

BO_ 256 DRIVE_STATUS: 8 ENGINE
 SG_ VehicleSpeed : 0|16@1+ (0.01,0) [0|320] "km/h" BRAKE
 SG_ CoolantTemp : 36|8@1- (1,-40) [-40|215] "degC" BRAKE

BO_ 512 BRAKE_STATUS: 8 BRAKE
 SG_ BrakePressure : 0|12@0- (0.5,0) [-1000|1000] "bar" ENGINE`;

describe("parseDbc", () => {
  it("parses nodes, messages and signals with their scaling", () => {
    const database = parseDbc(DBC);

    expect(database.nodes).toEqual(["ENGINE", "BRAKE"]);
    expect(database.messages).toHaveLength(2);

    const drive = findMessage(database, 256);
    expect(drive?.name).toBe("DRIVE_STATUS");
    expect(drive?.dlc).toBe(8);
    expect(drive?.sender).toBe("ENGINE");

    const speed = drive?.signals[0];
    expect(speed).toEqual({
      name: "VehicleSpeed",
      startBit: 0,
      length: 16,
      byteOrder: "intel",
      isSigned: false,
      scale: 0.01,
      offset: 0,
      min: 0,
      max: 320,
      unit: "km/h",
      receivers: ["BRAKE"],
    });

    const coolant = drive?.signals[1];
    expect(coolant?.isSigned).toBe(true);
    expect(coolant?.offset).toBe(-40);
    expect(coolant?.unit).toBe("degC");
  });

  it("parses Motorola big-endian signals and negative ranges", () => {
    const database = parseDbc(DBC);
    const brake = findMessage(database, 512);

    expect(brake?.signals[0]).toMatchObject({
      name: "BrakePressure",
      startBit: 0,
      length: 12,
      byteOrder: "motorola",
      isSigned: true,
      scale: 0.5,
      min: -1000,
      max: 1000,
      unit: "bar",
    });
  });

  it("ignores comments, attributes and other records it does not model", () => {
    const database = parseDbc(`${DBC}

CM_ BO_ 256 "a comment";
BA_DEF_ BO_ "GenMsgCycleTime" INT 0 10000;
VAL_ 256 VehicleSpeed 0 "stopped" 1 "moving" ;
`);

    expect(database.messages).toHaveLength(2);
  });

  it("rejects a DBC without any message", () => {
    expect(() => parseDbc('VERSION ""\nBU_: ENGINE\n')).toThrow(ValidationError);
    expect(() => parseDbc('VERSION ""\nBU_: ENGINE\n')).toThrow(/no BO_/);
  });

  it("rejects a malformed message definition", () => {
    expect(() => parseDbc("BO_ 256 DRIVE_STATUS: eight ENGINE")).toThrow(/malformed BO_/);
  });

  it("rejects a malformed signal definition", () => {
    expect(() =>
      parseDbc(
        "BO_ 256 DRIVE_STATUS: 8 ENGINE\n SG_ VehicleSpeed : 0|16@1+ (0.01,0) [0|320] BRAKE\n",
      ),
    ).toThrow(/malformed SG_/);
  });

  it("rejects a signal that overruns its message payload", () => {
    expect(() =>
      parseDbc(
        'BO_ 256 DRIVE_STATUS: 8 ENGINE\n SG_ VehicleSpeed : 120|16@1+ (0.01,0) [0|320] "km/h" BRAKE\n',
      ),
    ).toThrow(/needs byte/);
  });

  it("rejects duplicate message ids", () => {
    expect(() =>
      parseDbc('BO_ 256 A: 8 ENGINE\nBO_ 256 B: 8 ENGINE\n SG_ C : 0|8@1+ (1,0) [0|1] "" BRAKE\n'),
    ).toThrow(/duplicate message id/);
  });

  it("rejects a zero scale", () => {
    expect(() => parseDbc('BO_ 256 A: 8 ENGINE\n SG_ C : 0|8@1+ (0,0) [0|1] "" BRAKE\n')).toThrow(
      /scale must not be zero/,
    );
  });
});
