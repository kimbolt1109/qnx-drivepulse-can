import { ValidationError } from "./errors";
import { signalBitSpan } from "./frameDecoder";
import type { ByteOrder, DbcDatabase, DbcMessageDef, DbcSignalDef } from "./models";

const MAX_DLC = 8;

const MESSAGE_PATTERN = /^BO_\s+(\d+)\s+([A-Za-z0-9_]+)\s*:\s*(\d+)\s+([A-Za-z0-9_]+)\s*$/;
const SIGNAL_PATTERN =
  /^SG_\s+([A-Za-z0-9_]+)\s+M?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(\s*([-+0-9.eE]+)\s*,\s*([-+0-9.eE]+)\s*\)\s*\[\s*([-+0-9.eE]+)\s*\|\s*([-+0-9.eE]+)\s*\]\s*"([^"]*)"\s*(.*)$/;
const NODES_PATTERN = /^BU_\s*:\s*(.*)$/;

interface PendingMessage {
  id: number;
  name: string;
  dlc: number;
  sender: string;
  signals: DbcSignalDef[];
}

function parseNumber(raw: string, context: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new ValidationError(`${context} must be a finite number, got "${raw}"`);
  }
  return parsed;
}

function parseSignal(line: string, lineNumber: number): DbcSignalDef {
  const match = SIGNAL_PATTERN.exec(line.trim());
  if (match === null) {
    throw new ValidationError(`line ${lineNumber}: malformed SG_ signal definition`);
  }
  const [
    ,
    name,
    startBitRaw,
    lengthRaw,
    orderRaw,
    signRaw,
    scaleRaw,
    offsetRaw,
    minRaw,
    maxRaw,
    unit,
    receiversRaw,
  ] = match;
  if (name === undefined) {
    throw new ValidationError(`line ${lineNumber}: signal definition has no name`);
  }
  const startBit = parseNumber(startBitRaw ?? "", `line ${lineNumber}: ${name} startBit`);
  const length = parseNumber(lengthRaw ?? "", `line ${lineNumber}: ${name} length`);
  if (!Number.isInteger(startBit) || startBit < 0) {
    throw new ValidationError(
      `line ${lineNumber}: ${name} startBit must be a non-negative integer`,
    );
  }
  if (!Number.isInteger(length) || length < 1 || length > 64) {
    throw new ValidationError(`line ${lineNumber}: ${name} length must be an integer in 1..64`);
  }
  const byteOrder: ByteOrder = orderRaw === "1" ? "intel" : "motorola";
  const signal: DbcSignalDef = {
    name,
    startBit,
    length,
    byteOrder,
    isSigned: signRaw === "-",
    scale: parseNumber(scaleRaw ?? "", `line ${lineNumber}: ${name} scale`),
    offset: parseNumber(offsetRaw ?? "", `line ${lineNumber}: ${name} offset`),
    min: parseNumber(minRaw ?? "", `line ${lineNumber}: ${name} min`),
    max: parseNumber(maxRaw ?? "", `line ${lineNumber}: ${name} max`),
    unit: unit ?? "",
    receivers: (receiversRaw ?? "")
      .split(/[,\s]+/)
      .filter((receiver) => receiver !== "" && receiver !== "Vector__XXX"),
  };
  if (signal.scale === 0) {
    throw new ValidationError(`line ${lineNumber}: ${name} scale must not be zero`);
  }
  return signal;
}

function validateSignalFitsDlc(
  message: string,
  dlc: number,
  signal: DbcSignalDef,
  lineNumber: number,
): void {
  const span = signalBitSpan(signal);
  if (span.lastByte >= dlc) {
    throw new ValidationError(
      `line ${lineNumber}: ${message}.${signal.name} needs byte ${span.lastByte} but the message is ${dlc} bytes`,
    );
  }
}

/**
 * Parse the Vector DBC subset DrivePulse needs: `BU_`, `BO_` and `SG_` records with
 * byte order, signedness, scale, offset, range and unit. Everything else in a real
 * DBC (comments, attributes, value tables) is ignored on purpose.
 */
export function parseDbc(text: string): DbcDatabase {
  const nodes: string[] = [];
  const messages: DbcMessageDef[] = [];
  let pending: PendingMessage | undefined;
  const lines = text.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    const line = raw.trim();
    if (line === "" || line.startsWith("//")) {
      continue;
    }
    const lineNumber = index + 1;

    if (line.startsWith("BO_")) {
      if (pending !== undefined) {
        messages.push(pending);
      }
      const match = MESSAGE_PATTERN.exec(line);
      if (match === null) {
        throw new ValidationError(`line ${lineNumber}: malformed BO_ message definition`);
      }
      const [, idRaw, name, dlcRaw, sender] = match;
      const id = parseNumber(idRaw ?? "", `line ${lineNumber}: message id`);
      const dlc = parseNumber(dlcRaw ?? "", `line ${lineNumber}: message dlc`);
      if (!Number.isInteger(id) || id < 0 || id > 0x1fffffff) {
        throw new ValidationError(
          `line ${lineNumber}: message id must be an integer in 0..0x1FFFFFFF`,
        );
      }
      if (!Number.isInteger(dlc) || dlc < 0 || dlc > MAX_DLC) {
        throw new ValidationError(
          `line ${lineNumber}: message dlc must be an integer in 0..${MAX_DLC}`,
        );
      }
      if (name === undefined || sender === undefined) {
        throw new ValidationError(`line ${lineNumber}: message needs a name and a sender`);
      }
      if (messages.some((message) => message.id === id)) {
        throw new ValidationError(`line ${lineNumber}: duplicate message id 0x${id.toString(16)}`);
      }
      pending = { id, name, dlc, sender, signals: [] };
      continue;
    }

    if (line.startsWith("SG_")) {
      if (pending === undefined) {
        throw new ValidationError(`line ${lineNumber}: SG_ signal outside of a BO_ message`);
      }
      const signal = parseSignal(line, lineNumber);
      if (pending.signals.some((existing) => existing.name === signal.name)) {
        throw new ValidationError(
          `line ${lineNumber}: duplicate signal ${pending.name}.${signal.name}`,
        );
      }
      validateSignalFitsDlc(pending.name, pending.dlc, signal, lineNumber);
      pending.signals.push(signal);
      continue;
    }

    if (line.startsWith("BU_:")) {
      const match = NODES_PATTERN.exec(line);
      const nodeText = match?.[1] ?? "";
      for (const node of nodeText.split(/\s+/)) {
        if (node !== "" && !nodes.includes(node)) {
          nodes.push(node);
        }
      }
      continue;
    }
  }

  if (pending !== undefined) {
    messages.push(pending);
  }

  if (messages.length === 0) {
    throw new ValidationError("DBC contains no BO_ message definitions");
  }

  return {
    nodes,
    messages: messages.map((message) => ({
      id: message.id,
      name: message.name,
      dlc: message.dlc,
      sender: message.sender,
      signals: message.signals,
    })),
  };
}

/** Find a message definition by arbitration id, or `undefined` when the DBC has none. */
export function findMessage(database: DbcDatabase, id: number): DbcMessageDef | undefined {
  return database.messages.find((message) => message.id === id);
}
