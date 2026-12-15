import type { CanAnomaly } from "./models";

/** Tuning knobs of the watchdog. Every value is optional and defaults sensibly. */
export interface WatchdogConfig {
  /** Expected cycle time of one ECU message in milliseconds. */
  readonly expectedPeriodMs: number;
  /** A message silent for longer than `expectedPeriodMs * timeoutFactor` is timed out. */
  readonly timeoutFactor: number;
  /** Largest forward step of the rolling counter that is still plausible (0 means frozen). */
  readonly maxCounterJump: number;
  /** Largest physically plausible change per millisecond for the watched signals. */
  readonly maxSlewPerMs: number;
  /** Signal names the slew guard watches. Empty means "watch nothing". */
  readonly slewSignals: readonly string[];
}

/** One decoded frame as the watchdog sees it. */
export interface WatchdogObservation {
  readonly messageId: number;
  readonly timestampMs: number;
  readonly crcValid: boolean;
  readonly counter: number | null;
  readonly values: Readonly<Record<string, number>>;
}

export const DEFAULT_WATCHDOG_CONFIG: WatchdogConfig = {
  expectedPeriodMs: 20,
  timeoutFactor: 3,
  maxCounterJump: 1,
  maxSlewPerMs: 1000,
  slewSignals: [],
};

interface MessageState {
  lastObservedMs: number;
  lastCounter: number | null;
  timeoutAnnounced: boolean;
  values: Record<string, number>;
}

/**
 * `AnomalyWatchdog` is the automotive safety monitor behind the cockpit's red
 * annunciators. It is pure: callers feed it observations and ticks, and it answers
 * with the anomalies it just detected.
 */
export class AnomalyWatchdog {
  private readonly config: WatchdogConfig;
  private readonly state = new Map<number, MessageState>();

  constructor(config: Partial<WatchdogConfig> = {}) {
    const merged: WatchdogConfig = { ...DEFAULT_WATCHDOG_CONFIG, ...config };
    if (!(merged.expectedPeriodMs > 0)) {
      throw new RangeError("expectedPeriodMs must be greater than zero");
    }
    if (!(merged.timeoutFactor > 0)) {
      throw new RangeError("timeoutFactor must be greater than zero");
    }
    if (merged.maxCounterJump < 0) {
      throw new RangeError("maxCounterJump must not be negative");
    }
    if (!(merged.maxSlewPerMs > 0)) {
      throw new RangeError("maxSlewPerMs must be greater than zero");
    }
    this.config = merged;
  }

  reset(): void {
    this.state.clear();
  }

  /** Feed one decoded frame; returns the anomalies it triggers. */
  observe(observation: WatchdogObservation): CanAnomaly[] {
    const anomalies: CanAnomaly[] = [];
    const previous = this.state.get(observation.messageId);
    const next: MessageState = {
      lastObservedMs: observation.timestampMs,
      lastCounter: observation.counter,
      timeoutAnnounced: false,
      values: { ...previous?.values, ...observation.values },
    };

    if (!observation.crcValid) {
      anomalies.push({
        code: "CRC_MISMATCH",
        messageId: observation.messageId,
        detail: "SAE J1850 CRC-8 checksum does not match the payload",
      });
    }

    if (previous !== undefined && observation.counter !== null) {
      const delta = this.counterDelta(previous.lastCounter, observation.counter);
      const missedSteps = delta === null || delta === 0 ? 0 : delta - 1;
      const isFrozen = delta !== null && delta === 0;
      if (delta !== null && (isFrozen || missedSteps > this.config.maxCounterJump)) {
        anomalies.push({
          code: "COUNTER_JUMP",
          messageId: observation.messageId,
          detail: isFrozen
            ? "rolling counter froze between messages"
            : `rolling counter skipped ${missedSteps} step(s)`,
        });
      }
    }

    if (previous !== undefined) {
      const elapsedMs = observation.timestampMs - previous.lastObservedMs;
      for (const signalName of this.config.slewSignals) {
        const before = previous.values[signalName];
        const after = observation.values[signalName];
        if (before === undefined || after === undefined) {
          continue;
        }
        const delta = this.slewDelta(before, after, elapsedMs);
        if (delta !== null && delta > this.config.maxSlewPerMs) {
          anomalies.push({
            code: "SLEW_EXCEEDED",
            messageId: observation.messageId,
            signal: signalName,
            detail: `${signalName} moved ${Math.abs(after - before).toFixed(3)} in ${elapsedMs} ms (${delta.toFixed(3)}/ms)`,
          });
        }
      }
    }

    this.state.set(observation.messageId, next);
    return anomalies;
  }

  /**
   * Advance the clock without a frame: any message that has been silent for longer
   * than the timeout window is reported once, not on every tick.
   */
  tick(nowMs: number): CanAnomaly[] {
    const anomalies: CanAnomaly[] = [];
    const limit = this.config.expectedPeriodMs * this.config.timeoutFactor;
    for (const [messageId, state] of this.state) {
      if (state.timeoutAnnounced) {
        continue;
      }
      const silentMs = nowMs - state.lastObservedMs;
      if (silentMs > limit) {
        state.timeoutAnnounced = true;
        anomalies.push({
          code: "ECU_TIMEOUT",
          messageId,
          detail: `ECU silent for ${silentMs} ms (limit ${limit} ms)`,
        });
      }
    }
    return anomalies;
  }

  private counterDelta(previous: number | null, current: number): number | null {
    if (previous === null) {
      return null;
    }
    return (current - previous + 16) % 16;
  }

  private slewDelta(before: number, after: number, elapsedMs: number): number | null {
    if (elapsedMs <= 0) {
      return null;
    }
    return Math.abs(after - before) / elapsedMs;
  }
}
