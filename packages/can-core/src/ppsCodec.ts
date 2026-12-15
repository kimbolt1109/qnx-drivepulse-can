import { ValidationError } from "./errors";
import type { PpsDeltaDocument, PpsEntry, PpsValue, PpsValueKind } from "./models";
import { TELEMETRY_CHANNEL } from "./models";

// Real PPS attribute lines are `name:encoding:value`. Numbers use `n`, booleans `b`, and
// strings have an EMPTY encoding (`name::value`), so the string token is "".
const KINDS: Record<PpsValueKind, string> = { number: "n", boolean: "b", string: "" };

/** The fields a frame contributes to its PPS delta, in wire order. */
export interface PpsFrameInput {
  readonly messageId: number;
  readonly timestampMs: number;
  readonly crcValid: boolean;
  readonly signals: readonly { readonly name: string; readonly value: number }[];
  readonly anomalies: readonly { readonly code: string }[];
}

/**
 * PPS numbers are always written deterministically: whole numbers as integers,
 * everything else with exactly three decimals, so both language bindings agree
 * byte for byte.
 */
export function formatPpsNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new ValidationError(`PPS numbers must be finite, got ${String(value)}`);
  }
  return Number.isInteger(value) ? `${value}` : value.toFixed(3);
}

function formatPpsValue(entry: PpsEntry): string {
  if (entry.kind === "number") {
    if (typeof entry.value !== "number") {
      throw new ValidationError(
        `PPS entry "${entry.key}" is a number but carries ${String(entry.value)}`,
      );
    }
    return formatPpsNumber(entry.value);
  }
  if (entry.kind === "boolean") {
    if (typeof entry.value !== "boolean") {
      throw new ValidationError(
        `PPS entry "${entry.key}" is a boolean but carries ${String(entry.value)}`,
      );
    }
    return entry.value ? "true" : "false";
  }
  if (typeof entry.value !== "string") {
    throw new ValidationError(
      `PPS entry "${entry.key}" is a string but carries ${String(entry.value)}`,
    );
  }
  return entry.value;
}

/** Build an in-memory delta document (the channel plus its ordered entries). */
export function createPpsDelta(channel: string, entries: readonly PpsEntry[]): PpsDeltaDocument {
  if (channel.trim() === "") {
    throw new ValidationError("PPS channel must be a non-empty string");
  }
  return { channel, entries: [...entries] };
}

/**
 * Serialize a delta document to the QNX PPS wire form: a `@channel` header followed
 * by one `key:type:value` line per entry. Strings have an empty type, so they read
 * `key::value`, exactly as the QNX PPS service writes them.
 */
export function encodePpsDelta(document: PpsDeltaDocument): string {
  const lines = [`@${document.channel}`];
  for (const entry of document.entries) {
    lines.push(`${entry.key}:${KINDS[entry.kind]}:${formatPpsValue(entry)}`);
  }
  return lines.join("\n");
}

function parseValue(kind: PpsValueKind, raw: string, line: string): PpsValue {
  if (kind === "number") {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      throw new ValidationError(`PPS line "${line}" has a non-numeric value`);
    }
    return parsed;
  }
  if (kind === "boolean") {
    if (raw === "true") {
      return true;
    }
    if (raw === "false") {
      return false;
    }
    throw new ValidationError(`PPS line "${line}" has a non-boolean value`);
  }
  return raw;
}

/** Parse the QNX PPS delta wire form back into a document. */
export function parsePpsDelta(text: string): PpsDeltaDocument {
  const lines = text.split(/\r?\n/);
  const header = lines[0];
  if (header === undefined || !header.startsWith("@") || header.length < 2) {
    throw new ValidationError("PPS document must start with an @channel header");
  }
  const channel = header.slice(1).trim();
  const entries: PpsEntry[] = [];
  for (const line of lines.slice(1)) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    const firstColon = trimmed.indexOf(":");
    const secondColon = trimmed.indexOf(":", firstColon + 1);
    if (firstColon <= 0 || secondColon < 0) {
      throw new ValidationError(`PPS line "${trimmed}" is not key:type:value`);
    }
    const key = trimmed.slice(0, firstColon);
    const token = trimmed.slice(firstColon + 1, secondColon);
    const raw = trimmed.slice(secondColon + 1);
    const kind = (Object.keys(KINDS) as PpsValueKind[]).find(
      (candidate) => KINDS[candidate] === token,
    );
    if (kind === undefined) {
      throw new ValidationError(`PPS line "${trimmed}" has an unknown type "${token}"`);
    }
    entries.push({ key, kind, value: parseValue(kind, raw, trimmed) });
  }
  return { channel, entries };
}

function sameValue(left: PpsEntry, right: PpsEntry): boolean {
  return left.kind === right.kind && left.value === right.value;
}

/**
 * Delta semantics: keep the entries of `next` whose value is new or changed, drop
 * every unchanged key so PPS subscribers only see the fields that actually moved.
 */
export function diffPpsEntries(
  previous: readonly PpsEntry[],
  next: readonly PpsEntry[],
): PpsEntry[] {
  const before = new Map(previous.map((entry) => [entry.key, entry]));
  return next.filter((entry) => {
    const existing = before.get(entry.key);
    return existing === undefined || !sameValue(existing, entry);
  });
}

/** The PPS delta of one decoded frame, in a stable field order. */
export function createFrameDelta(frame: PpsFrameInput): PpsDeltaDocument {
  const entries: PpsEntry[] = [
    { key: "ts", kind: "number", value: Math.trunc(frame.timestampMs) },
    { key: "msgId", kind: "number", value: frame.messageId },
  ];
  for (const signal of frame.signals) {
    entries.push({ key: signal.name, kind: "number", value: signal.value });
  }
  entries.push({ key: "crcValid", kind: "boolean", value: frame.crcValid });
  entries.push({
    key: "anomalies",
    kind: "string",
    value: frame.anomalies.map((anomaly) => anomaly.code).join(","),
  });
  return createPpsDelta(TELEMETRY_CHANNEL, entries);
}
