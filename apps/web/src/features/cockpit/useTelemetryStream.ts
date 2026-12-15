import { useCallback, useEffect, useMemo, useState } from "react";

import {
  AnomalyWatchdog,
  computeSaeJ1850Crc8,
  createFrameDelta,
  decodeSignals,
  encodePpsDelta,
  findMessage,
  isFrameCrcValid,
  parseDbc,
  type CanAnomaly,
  type DecodedSignal,
} from "@drivepulse/can-core";

export const COCKPIT_SCENARIOS = [
  { name: "city-cruise", title: "City cruise" },
  { name: "can-spoof-attack", title: "CAN spoofing attack" },
  { name: "ecu-dropout", title: "ECU dropout" },
] as const;

export interface TelemetryStep {
  readonly atMs: number;
  readonly messageId: number;
  readonly messageName: string;
  readonly crcValid: boolean;
  readonly hex: string;
  readonly counter: number | null;
  readonly signals: readonly DecodedSignal[];
  readonly anomalies: readonly CanAnomaly[];
  readonly ppsText: string;
}

export interface TelemetryHandlers {
  onStep(step: TelemetryStep): void;
  onStatus(status: "live" | "offline"): void;
  onError(message: string): void;
}

/** A stream driver lets the cockpit run against the API or fully offline. */
export interface TelemetryDriver {
  readonly label: string;
  start(handlers: TelemetryHandlers, scenario: string): () => void;
}

const DBC_TEXT = `VERSION "DrivePulse cockpit offline database"

BU_: ENGINE

BO_ 256 DRIVE_STATUS: 8 ENGINE
 SG_ VehicleSpeed : 0|16@1+ (0.01,0) [0|320] "km/h" ENGINE
 SG_ EngineRpm : 16|16@1+ (0.25,0) [0|9000] "rpm" ENGINE
 SG_ Gear : 32|4@1+ (1,-3) [-3|4] "" ENGINE
 SG_ CoolantTemp : 36|8@1+ (1,-40) [-40|215] "degC" ENGINE
 SG_ RollingCounter : 44|4@1+ (1,0) [0|15] "" ENGINE
 SG_ Crc8 : 48|8@1+ (1,0) [0|255] "" ENGINE`;

const database = parseDbc(DBC_TEXT);
const message = findMessage(database, 256);

interface DriveStatus {
  readonly speedKmh: number;
  readonly rpm: number;
  readonly gear: number;
  readonly coolantC: number;
  readonly counter: number;
  readonly spoofed?: boolean;
  readonly atMs: number;
}

function packFrame(status: DriveStatus): readonly number[] {
  const speedRaw = Math.round(status.speedKmh / 0.01);
  const rpmRaw = Math.round(status.rpm / 0.25);
  const coolantRaw = status.coolantC + 40;
  const data = [
    speedRaw & 0xff,
    (speedRaw >> 8) & 0xff,
    rpmRaw & 0xff,
    (rpmRaw >> 8) & 0xff,
    ((coolantRaw & 0x0f) << 4) | ((status.gear + 3) & 0x0f),
    ((status.counter & 0x0f) << 4) | ((coolantRaw >> 4) & 0x0f),
    0,
    0,
  ];
  data[6] = computeSaeJ1850Crc8(data.slice(0, 6));
  if (status.spoofed === true) {
    data[6] = data[6] ^ 0xff;
  }
  return data;
}

function scenarioStatuses(scenario: string): readonly DriveStatus[] {
  if (scenario === "can-spoof-attack") {
    return Array.from({ length: 12 }, (_, index) => ({
      atMs: index * 20,
      speedKmh: 60 + index * 0.5,
      rpm: 2000 + index * 10,
      gear: 3,
      coolantC: 90,
      counter: index % 16,
      spoofed: index >= 4 && index % 3 === 0,
    }));
  }
  if (scenario === "ecu-dropout") {
    const frames: DriveStatus[] = Array.from({ length: 10 }, (_, index) => ({
      atMs: index * 20,
      speedKmh: 50 + index * 0.5,
      rpm: 1800 + index * 10,
      gear: 3,
      coolantC: 91,
      counter: index % 16,
    }));
    frames.push({
      atMs: 900,
      speedKmh: 0,
      rpm: 900,
      gear: 0,
      coolantC: 60,
      counter: 11,
    });
    return frames;
  }
  return Array.from({ length: 12 }, (_, index) => ({
    atMs: index * 20,
    speedKmh: 30 + index * 0.5,
    rpm: 1200 + index * 15,
    gear: 2,
    coolantC: 88,
    counter: index % 16,
  }));
}

function describeFrame(id: number, data: readonly number[]): string {
  const bytes = data.map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
  return `${id.toString(16).padStart(3, "0")} ${bytes}`;
}

/**
 * Deterministic offline replay: the same DBC, decoder, watchdog and PPS codec
 * the API runs, so the cockpit keeps working with no server at all.
 */
export function createLocalDriver(): TelemetryDriver {
  return {
    label: "local replay",
    start(handlers, scenario) {
      if (message === undefined) {
        handlers.onError("the offline DBC has no DRIVE_STATUS message");
        return () => undefined;
      }
      handlers.onStatus("live");
      const watchdog = new AnomalyWatchdog({
        expectedPeriodMs: 20,
        timeoutFactor: 3,
        maxCounterJump: 1,
        maxSlewPerMs: 2.5,
        slewSignals: ["VehicleSpeed"],
      });
      for (const status of scenarioStatuses(scenario)) {
        const data = packFrame(status);
        const frame = { id: 256, data, timestampMs: status.atMs };
        const pending = watchdog.tick(status.atMs);
        const signals = decodeSignals(message, frame);
        const crcSignal = message.signals.find((signal) => signal.name === "Crc8");
        const crcValid = crcSignal === undefined || isFrameCrcValid(frame, crcSignal.startBit / 8);
        const values: Record<string, number> = {};
        for (const signal of signals) {
          values[signal.name] = signal.value;
        }
        const anomalies = [
          ...pending,
          ...watchdog.observe({
            messageId: 256,
            timestampMs: status.atMs,
            crcValid,
            counter: signals.find((signal) => signal.name === "RollingCounter")?.rawValue ?? null,
            values,
          }),
        ];
        handlers.onStep({
          atMs: status.atMs,
          messageId: 256,
          messageName: message.name,
          crcValid,
          hex: describeFrame(256, data),
          counter: signals.find((signal) => signal.name === "RollingCounter")?.rawValue ?? null,
          signals,
          anomalies,
          ppsText: encodePpsDelta(
            createFrameDelta({
              messageId: 256,
              timestampMs: status.atMs,
              crcValid,
              signals,
              anomalies,
            }),
          ),
        });
      }
      return () => undefined;
    },
  };
}

interface SsePayload {
  readonly atMs: number;
  readonly hex: string;
  readonly messageId: number;
  readonly messageName: string;
  readonly crcValid: boolean;
  readonly signals: readonly DecodedSignal[];
  readonly anomalies: readonly CanAnomaly[];
  readonly ppsText: string;
}

/**
 * Subscribes to the API's SSE replay, with `once=true` so it always ends. A stream
 * that ends after delivering frames is a finished replay, not an error; only a
 * stream that never delivered anything is reported so a fallback can take over.
 */
export function createSseDriver(apiBaseUrl: string): TelemetryDriver {
  return {
    label: "api stream",
    start(handlers, scenario) {
      if (typeof EventSource === "undefined") {
        handlers.onError("this browser has no EventSource, so the API stream is unavailable");
        return () => undefined;
      }
      const url = `${apiBaseUrl}/api/v1/stream?scenario=${encodeURIComponent(scenario)}&once=true`;
      const source = new EventSource(url);
      let receivedFrames = 0;
      source.addEventListener("open", () => handlers.onStatus("live"));
      source.addEventListener("telemetry", (event) => {
        const payload = JSON.parse((event as MessageEvent<string>).data) as SsePayload;
        receivedFrames += 1;
        handlers.onStep({
          atMs: payload.atMs,
          messageId: payload.messageId,
          messageName: payload.messageName,
          crcValid: payload.crcValid,
          hex: payload.hex,
          counter:
            payload.signals.find((signal) => signal.name === "RollingCounter")?.rawValue ?? null,
          signals: payload.signals,
          anomalies: payload.anomalies,
          ppsText: payload.ppsText,
        });
      });
      source.addEventListener("error", () => {
        source.close();
        if (receivedFrames > 0) {
          return;
        }
        handlers.onError("could not reach the telemetry API");
        handlers.onStatus("offline");
      });
      return () => source.close();
    },
  };
}

/**
 * Runs `primary` and, when it fails before delivering a single frame, switches to
 * `fallback` so the cockpit keeps working with no API running.
 */
export function createFallbackDriver(
  primary: TelemetryDriver,
  fallback: TelemetryDriver,
): TelemetryDriver {
  return {
    label: `${primary.label}, falling back to ${fallback.label}`,
    start(handlers, scenario) {
      let hasFrames = false;
      let stopFallback: (() => void) | undefined;
      const stopPrimary = primary.start(
        {
          onStep: (step) => {
            hasFrames = true;
            handlers.onStep(step);
          },
          onStatus: (status) => {
            if (stopFallback === undefined) {
              handlers.onStatus(status);
            }
          },
          onError: (message) => {
            if (hasFrames || stopFallback !== undefined) {
              handlers.onError(message);
              return;
            }
            stopFallback = fallback.start(handlers, scenario);
          },
        },
        scenario,
      );
      return () => {
        stopPrimary();
        stopFallback?.();
      };
    },
  };
}

export interface TelemetryStreamState {
  readonly scenario: string;
  readonly status: "idle" | "live" | "offline" | "error";
  readonly speedKmh: number;
  readonly rpm: number;
  readonly gear: number;
  readonly coolantTempC: number;
  readonly batteryPercent: number;
  readonly frames: readonly TelemetryStep[];
  readonly anomalies: readonly CanAnomaly[];
  readonly ppsLines: readonly string[];
  readonly errorMessage?: string;
}

export interface TelemetryStreamOptions {
  readonly apiBaseUrl: string;
  readonly scenario?: string;
  readonly driver?: TelemetryDriver;
}

const EMPTY_STATE: Omit<TelemetryStreamState, "scenario" | "status"> = {
  speedKmh: 0,
  rpm: 0,
  gear: 0,
  coolantTempC: 0,
  batteryPercent: 0,
  frames: [],
  anomalies: [],
  ppsLines: [],
};

function batteryFor(speedKmh: number): number {
  return Math.max(20, Math.round(95 - speedKmh * 0.05));
}

function signalValue(signals: readonly DecodedSignal[], name: string): number {
  return signals.find((signal) => signal.name === name)?.value ?? 0;
}

/**
 * Drives the cockpit from the API stream when it is up, or from the built-in
 * deterministic replay passed in as `driver`. State stays a pure reduce of steps.
 */
export function useTelemetryStream(options: TelemetryStreamOptions): TelemetryStreamState & {
  selectScenario: (scenario: string) => void;
} {
  const [scenario, setScenario] = useState<string>(options.scenario ?? COCKPIT_SCENARIOS[0].name);
  const [status, setStatus] = useState<TelemetryStreamState["status"]>("idle");
  const [state, setState] = useState(EMPTY_STATE);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const driver = useMemo<TelemetryDriver>(
    () =>
      options.driver ??
      createFallbackDriver(createSseDriver(options.apiBaseUrl), createLocalDriver()),
    [options.apiBaseUrl, options.driver],
  );

  useEffect(() => {
    setState(EMPTY_STATE);
    setErrorMessage(undefined);
    setStatus("idle");
    const stop = driver.start(
      {
        onStatus: (next) => setStatus(next),
        onError: (message) => {
          setErrorMessage(message);
          setStatus("error");
        },
        onStep: (step) => {
          setState((current) => {
            const speed = signalValue(step.signals, "VehicleSpeed");
            const anomalies = [...current.anomalies];
            for (const anomaly of step.anomalies) {
              if (!anomalies.some((known) => known.code === anomaly.code)) {
                anomalies.push(anomaly);
              }
            }
            return {
              speedKmh: speed,
              rpm: signalValue(step.signals, "EngineRpm"),
              gear: signalValue(step.signals, "Gear"),
              coolantTempC: signalValue(step.signals, "CoolantTemp"),
              batteryPercent: batteryFor(speed),
              frames: [...current.frames, step],
              anomalies,
              ppsLines: [...current.ppsLines, step.ppsText],
            };
          });
        },
      },
      scenario,
    );
    return stop;
  }, [driver, scenario]);

  const selectScenario = useCallback((next: string) => {
    setScenario(next);
  }, []);

  return { ...state, scenario, status, errorMessage, selectScenario };
}
