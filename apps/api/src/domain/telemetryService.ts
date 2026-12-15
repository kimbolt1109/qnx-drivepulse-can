import {
  AnomalyWatchdog,
  CanCoreError,
  createFrameDelta,
  decodeSignals,
  encodePpsDelta,
  findMessage,
  isFrameCrcValid,
  parseDbc,
  type CanAnomaly,
  type CanFrame,
  type DbcDatabase,
  type DecodedFrameResult,
  type DecodedSignal,
  type PpsDeltaDocument,
  type PpsEntry,
  type WatchdogConfig,
} from "@drivepulse/can-core";

import { NotFoundError, ValidationError } from "../lib/errors";

export interface ScenarioSummary {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly frameCount: number;
  readonly durationMs: number;
  readonly injectedAnomalies: readonly string[];
}

/** One scheduled frame of a scenario replay, relative to the scenario's start. */
export interface ReplayFrame {
  readonly atMs: number;
  readonly frame: CanFrame;
}

/** The port the API reads CAN traffic from: the simulator here, a bus later. */
export interface CanSourcePort {
  database(): DbcDatabase;
  listScenarios(): readonly ScenarioSummary[];
  scenarioFrames(name: string): readonly ReplayFrame[];
}

/** The port QNX PPS delta documents leave through: a file here, `/pps` later. */
export interface PpsSinkPort {
  write(document: PpsDeltaDocument): void;
  history(): readonly string[];
}

export interface DecodeRequest {
  readonly dbcText?: string;
  readonly frames: readonly CanFrame[];
}

export interface DecodeResponse {
  readonly results: readonly DecodedFrameResult[];
  readonly ppsText: string;
}

export interface ReplayStep {
  readonly atMs: number;
  readonly hex: string;
  readonly result: DecodedFrameResult;
}

/** Render a CAN frame as the classic `1ff 15 22 4a ...` hex dump. */
export function describeCanFrame(frame: CanFrame): string {
  const bytes = frame.data.map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
  return `${frame.id.toString(16).padStart(3, "0")} ${bytes}`;
}

export interface TelemetryServiceOptions {
  readonly watchdog?: Partial<WatchdogConfig>;
}

const CRC_SIGNAL_NAME = "Crc8";
const COUNTER_SIGNAL_NAME = "RollingCounter";

/**
 * `TelemetryService` is the whole behaviour of DrivePulse: it lists the built-in
 * driving scenarios, decodes CAN frames, detects automotive anomalies, and turns
 * every decoded frame into a QNX PPS delta document. It talks only to ports.
 */
export class TelemetryService {
  private readonly watchdog: AnomalyWatchdog;
  private readonly previousEntries = new Map<number, readonly PpsEntry[]>();

  constructor(
    private readonly source: CanSourcePort,
    private readonly sink: PpsSinkPort,
    options: TelemetryServiceOptions = {},
  ) {
    this.watchdog = new AnomalyWatchdog({
      expectedPeriodMs: 20,
      timeoutFactor: 3,
      maxCounterJump: 1,
      maxSlewPerMs: 2.5,
      slewSignals: ["VehicleSpeed"],
      ...options.watchdog,
    });
  }

  listScenarios(): readonly ScenarioSummary[] {
    return this.source.listScenarios();
  }

  /** Resolve a scenario by name, or raise `NotFoundError` for an unknown one. */
  scenario(name: string): ScenarioSummary {
    const scenario = this.source.listScenarios().find((candidate) => candidate.name === name);
    if (scenario === undefined) {
      throw new NotFoundError(`unknown scenario "${name}"`);
    }
    return scenario;
  }

  /**
   * Decode a batch of frames. The DBC is either the caller's own text or the
   * simulator's database; every result carries the QNX PPS delta of that frame.
   */
  decode(request: DecodeRequest): DecodeResponse {
    if (request.frames.length === 0) {
      throw new ValidationError("frames must contain at least one CAN frame");
    }
    const database =
      request.dbcText === undefined || request.dbcText.trim() === ""
        ? this.source.database()
        : this.parseDatabase(request.dbcText);
    this.watchdog.reset();
    this.previousEntries.clear();
    const results = request.frames.map((frame) => this.decodeFrame(database, frame));
    return {
      results,
      ppsText: results.map((result) => encodePpsDelta(result.ppsDelta)).join("\n"),
    };
  }

  /** Queue a whole scenario for live replay, starting from a clean watchdog. */
  replay(scenario: string): readonly ReplayStep[] {
    this.scenario(scenario);
    return this.buildSteps(scenario);
  }

  /**
   * Build the decoded steps of a scenario without publishing them, for the SSE
   * route and the web cockpit's tests: no timers, no sockets, no clock.
   */
  buildSteps(
    scenario: string,
    database: DbcDatabase = this.source.database(),
  ): readonly ReplayStep[] {
    this.scenario(scenario);
    this.watchdog.reset();
    this.previousEntries.clear();
    const pending: CanAnomaly[] = [];
    return this.source.scenarioFrames(scenario).map((step) => {
      pending.push(...this.watchdog.tick(step.atMs));
      const ticked = pending.splice(0, pending.length);
      return {
        atMs: step.atMs,
        hex: describeCanFrame(step.frame),
        result: this.decodeFrame(database, step.frame, ticked),
      };
    });
  }

  private decodeFrame(
    database: DbcDatabase,
    frame: CanFrame,
    tickAnomalies: readonly CanAnomaly[] = [],
  ): DecodedFrameResult {
    try {
      return this.decodeMessageFrame(database, frame, tickAnomalies);
    } catch (error) {
      if (error instanceof CanCoreError) {
        throw new ValidationError(error.message);
      }
      throw error;
    }
  }

  private parseDatabase(text: string): DbcDatabase {
    try {
      return parseDbc(text);
    } catch (error) {
      if (error instanceof CanCoreError) {
        throw new ValidationError(`invalid DBC: ${error.message}`);
      }
      throw error;
    }
  }

  private decodeMessageFrame(
    database: DbcDatabase,
    frame: CanFrame,
    tickAnomalies: readonly CanAnomaly[] = [],
  ): DecodedFrameResult {
    const message = findMessage(database, frame.id);
    if (message === undefined) {
      throw new ValidationError(`no DBC message for CAN id 0x${frame.id.toString(16)}`);
    }
    const signals: readonly DecodedSignal[] = decodeSignals(message, frame);
    const crcSignal = message.signals.find((signal) => signal.name === CRC_SIGNAL_NAME);
    const crcValid = crcSignal === undefined || isFrameCrcValid(frame, crcSignal.startBit / 8);
    const timestampMs = frame.timestampMs ?? 0;
    const anomalies = [
      ...tickAnomalies,
      ...this.collectAnomalies(message.id, signals, crcValid, timestampMs),
    ];
    const fullDelta = createFrameDelta({
      messageId: message.id,
      timestampMs,
      crcValid,
      signals,
      anomalies,
    });
    const previous = this.previousEntries.get(message.id) ?? [];
    const delta = {
      channel: fullDelta.channel,
      entries: diffEntries(previous, fullDelta.entries),
    };
    this.previousEntries.set(message.id, fullDelta.entries);
    this.sink.write(delta);
    return {
      messageId: message.id,
      messageName: message.name,
      timestampMs,
      crcValid,
      signals,
      anomalies,
      ppsDelta: delta,
    };
  }

  private collectAnomalies(
    messageId: number,
    signals: readonly DecodedSignal[],
    crcValid: boolean,
    timestampMs: number,
  ): readonly CanAnomaly[] {
    const counter = signals.find((signal) => signal.name === COUNTER_SIGNAL_NAME)?.rawValue ?? null;
    const values: Record<string, number> = {};
    for (const signal of signals) {
      values[signal.name] = signal.value;
    }
    return this.watchdog.observe({ messageId, timestampMs, crcValid, counter, values });
  }
}

function diffEntries(
  previous: readonly PpsEntry[],
  next: readonly PpsEntry[],
): readonly PpsEntry[] {
  const before = new Map(previous.map((entry) => [entry.key, entry]));
  return next.filter((entry) => {
    const existing = before.get(entry.key);
    return existing === undefined || existing.kind !== entry.kind || existing.value !== entry.value;
  });
}
