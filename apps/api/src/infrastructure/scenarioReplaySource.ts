import { computeSaeJ1850Crc8, parseDbc, type DbcDatabase } from "@drivepulse/can-core";

import type { CanSourcePort, ReplayFrame, ScenarioSummary } from "../domain/telemetryService";

const DBC_TEXT = `VERSION "DrivePulse QNX 8.0 built-in simulator database"

NS_ :
	NS_DESC_
	CM_
	BA_DEF_
	BA_
	VAL_

BS_:

BU_: ENGINE BRAKE

BO_ 256 DRIVE_STATUS: 8 ENGINE
 SG_ VehicleSpeed : 0|16@1+ (0.01,0) [0|320] "km/h" BRAKE
 SG_ EngineRpm : 16|16@1+ (0.25,0) [0|9000] "rpm" BRAKE
 SG_ Gear : 32|4@1+ (1,-3) [-3|4] "" BRAKE
 SG_ CoolantTemp : 36|8@1+ (1,-40) [-40|215] "degC" BRAKE
 SG_ RollingCounter : 44|4@1+ (1,0) [0|15] "" BRAKE
 SG_ Crc8 : 48|8@1+ (1,0) [0|255] "" BRAKE

BO_ 512 BRAKE_STATUS: 8 BRAKE
 SG_ AbsActive : 31|1@0+ (1,0) [0|1] "" ENGINE
 SG_ BrakePressure : 7|12@0- (0.5,0) [-1000|1000] "bar" ENGINE
 SG_ BrakeTempRear : 30|7@0+ (1,-50) [-50|77] "degC" ENGINE`;

const FRAME_ID = 256;
const PERIOD_MS = 20;

interface DriveStatus {
  readonly speedKmh: number;
  readonly rpm: number;
  readonly gear: number;
  readonly coolantC: number;
  readonly counter: number;
}

/**
 * Pack a DRIVE_STATUS payload the way the DBC lays it out: Intel little-endian
 * signals, a signed coolant byte, the rolling counter nibble and a SAE J1850
 * CRC-8 byte over the first six bytes.
 */
function driveStatusFrame(
  status: DriveStatus,
  crcValid = true,
  timestampMs = 0,
): ReplayFrame["frame"] {
  const speedRaw = Math.round(status.speedKmh / 0.01);
  const rpmRaw = Math.round(status.rpm / 0.25);
  const gearRaw = status.gear + 3;
  const coolantRaw = status.coolantC + 40;
  const data = [
    speedRaw & 0xff,
    (speedRaw >> 8) & 0xff,
    rpmRaw & 0xff,
    (rpmRaw >> 8) & 0xff,
    ((coolantRaw & 0x0f) << 4) | (gearRaw & 0x0f),
    ((status.counter & 0x0f) << 4) | ((coolantRaw >> 4) & 0x0f),
    0,
    0,
  ];
  data[6] = computeSaeJ1850Crc8(data.slice(0, 6));
  if (!crcValid) {
    data[6] = data[6] ^ 0xff;
  }
  return { id: FRAME_ID, data, timestampMs };
}

function replayFrames(statuses: readonly DriveStatus[]): ReplayFrame[] {
  return statuses.map((status, index) => ({
    atMs: index * PERIOD_MS,
    frame: driveStatusFrame(status, true, index * PERIOD_MS),
  }));
}

function cityCruise(): ReplayFrame[] {
  return replayFrames(
    Array.from({ length: 60 }, (_, index) => ({
      speedKmh: 30 + index * 0.5,
      rpm: 1200 + index * 15,
      gear: 2,
      coolantC: 88,
      counter: index % 16,
    })),
  );
}

function highwayAcceleration(): ReplayFrame[] {
  return replayFrames(
    Array.from({ length: 50 }, (_, index) => ({
      speedKmh: 80 + index * 2,
      rpm: 3000 + index * 60,
      gear: 5,
      coolantC: 92,
      counter: index % 16,
    })),
  );
}

/** A valid start, then spoofed frames whose CRC-8 byte no longer matches. */
function spoofAttack(): ReplayFrame[] {
  return Array.from({ length: 40 }, (_, index) => {
    const status: DriveStatus = {
      speedKmh: 60 + Math.sin(index / 3) * 4,
      rpm: 2000 + index * 10,
      gear: 3,
      coolantC: 90,
      counter: index % 16,
    };
    const isSpoofed = index >= 8 && index % 4 === 0;
    return {
      atMs: index * PERIOD_MS,
      frame: driveStatusFrame(status, !isSpoofed, index * PERIOD_MS),
    };
  });
}

/** The ECU goes quiet between 480 ms and 900 ms, which the watchdog must catch. */
function ecuDropout(): ReplayFrame[] {
  const before: DriveStatus[] = Array.from({ length: 25 }, (_, index) => ({
    speedKmh: 50 + index * 0.2,
    rpm: 1800 + index * 10,
    gear: 3,
    coolantC: 91,
    counter: index % 16,
  }));
  const frames = replayFrames(before);
  const last = frames[frames.length - 1];
  if (last === undefined) {
    return frames;
  }
  frames.push({
    atMs: 900,
    frame: driveStatusFrame(
      { speedKmh: 0, rpm: 900, gear: 0, coolantC: 60, counter: (before.length + 1) % 16 },
      true,
      900,
    ),
  });
  return frames;
}

interface ScenarioDefinition {
  readonly summary: ScenarioSummary;
  readonly frames: readonly ReplayFrame[];
}

function defineScenarios(): readonly ScenarioDefinition[] {
  return [
    {
      frames: cityCruise(),
      summary: {
        name: "city-cruise",
        title: "City cruise",
        description: "A slow urban drive at a steady 20 ms cycle with a healthy CRC and counter.",
        frameCount: 60,
        durationMs: 59 * PERIOD_MS,
        injectedAnomalies: [],
      },
    },
    {
      frames: highwayAcceleration(),
      summary: {
        name: "highway-acceleration",
        title: "Highway acceleration",
        description: "80 km/h to 178 km/h on-ramp pull, still inside the slew envelope.",
        frameCount: 50,
        durationMs: 49 * PERIOD_MS,
        injectedAnomalies: [],
      },
    },
    {
      frames: spoofAttack(),
      summary: {
        name: "can-spoof-attack",
        title: "CAN spoofing attack",
        description:
          "From 160 ms every fourth frame carries a forged CRC-8 checksum (8 frames in all).",
        frameCount: 40,
        durationMs: 39 * PERIOD_MS,
        injectedAnomalies: ["CRC_MISMATCH"],
      },
    },
    {
      frames: ecuDropout(),
      summary: {
        name: "ecu-dropout",
        title: "ECU dropout",
        description: "The engine ECU falls silent for 420 ms, far past its 60 ms timeout window.",
        frameCount: 26,
        durationMs: 900,
        injectedAnomalies: ["ECU_TIMEOUT"],
      },
    },
  ];
}

/** The simulated CAN bus behind the cockpit until real hardware is attached. */
export class ScenarioReplaySource implements CanSourcePort {
  private readonly parsedDatabase: DbcDatabase = parseDbc(DBC_TEXT);
  private readonly scenarios = defineScenarios();

  databaseText(): string {
    return DBC_TEXT;
  }

  database(): DbcDatabase {
    return this.parsedDatabase;
  }

  listScenarios(): readonly ScenarioSummary[] {
    return this.scenarios.map((scenario) => scenario.summary);
  }

  scenarioFrames(name: string): readonly ReplayFrame[] {
    const scenario = this.scenarios.find((candidate) => candidate.summary.name === name);
    if (scenario === undefined) {
      throw new Error(`unknown scenario "${name}"`);
    }
    return scenario.frames;
  }
}
