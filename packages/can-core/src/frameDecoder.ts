import { DecodeError, ValidationError } from "./errors";
import type { CanFrame, DbcMessageDef, DbcSignalDef, DecodedSignal } from "./models";

/** Byte span a signal occupies, expressed as absolute bit indices inside the frame payload. */
export interface SignalBitSpan {
  readonly firstByte: number;
  readonly lastByte: number;
  readonly bitCount: number;
}

const CRC8_POLYNOMIAL = 0x1d;

/**
 * Ordered absolute bit indices a signal occupies, in signal order: least
 * significant bit first for Intel, most significant bit first for Motorola.
 * Index 0 is the least significant bit of byte 0, so bit 7 is the MSB of byte 0
 * and bit 8 is the LSB of byte 1.
 *
 * This is standard Vector DBC numbering. An Intel (`@1`) start bit is the
 * signal's LSB. A Motorola (`@0`) start bit is the signal's MSB in "sawtooth"
 * numbering, so `7|16@0+` spans bytes 0-1 and decodes `12 34` as 0x1234.
 */
export function signalBitPositions(signal: DbcSignalDef): number[] {
  if (signal.byteOrder === "intel") {
    const positions: number[] = [];
    for (let index = 0; index < signal.length; index += 1) {
      positions.push(signal.startBit + index);
    }
    return positions;
  }
  // Motorola walks the classic "sawtooth": down to bit 0 of a byte, then jump to
  // bit 7 of the next byte.
  const positions: number[] = [];
  let position = signal.startBit;
  for (let index = 0; index < signal.length; index += 1) {
    positions.push(position);
    position = position % 8 === 0 ? position + 15 : position - 1;
  }
  return positions;
}

/** Byte span a signal touches, used to reject definitions that overrun the payload. */
export function signalBitSpan(signal: DbcSignalDef): SignalBitSpan {
  const positions = signalBitPositions(signal);
  if (positions.length === 0) {
    throw new ValidationError(`signal "${signal.name}" has no bits to extract`);
  }
  const first = Math.min(...positions);
  const last = Math.max(...positions);
  return {
    firstByte: Math.floor(first / 8),
    lastByte: Math.floor(last / 8),
    bitCount: positions.length,
  };
}

function assertFrame(message: DbcMessageDef, frame: CanFrame): void {
  if (frame.id !== message.id) {
    throw new DecodeError(
      `frame 0x${frame.id.toString(16)} does not match message ${message.name} (0x${message.id.toString(16)})`,
    );
  }
}

/** Extract the raw, un-scaled bit field of one signal as a signed or unsigned BigInt. */
export function extractRawSignal(frame: CanFrame, signal: DbcSignalDef): bigint {
  const positions = signalBitPositions(signal);
  let raw = 0n;
  for (let index = 0; index < positions.length; index += 1) {
    const absolute = positions[index];
    if (absolute === undefined) {
      throw new DecodeError(`signal "${signal.name}" has no bit ${index}`);
    }
    const byteIndex = Math.floor(absolute / 8);
    const byte = frame.data[byteIndex];
    if (byte === undefined) {
      throw new DecodeError(
        `frame 0x${frame.id.toString(16)} carries ${frame.data.length} bytes but signal "${signal.name}" needs byte ${byteIndex}`,
      );
    }
    const bit = (byte >> (absolute % 8)) & 1;
    if (signal.byteOrder === "intel") {
      // Intel positions run least significant bit first inside the frame.
      raw |= BigInt(bit) << BigInt(index);
    } else {
      // Motorola positions run most significant bit first inside the signal.
      raw = (raw << 1n) | BigInt(bit);
    }
  }
  return toTwosComplement(raw, signal.length, signal.isSigned);
}

function toTwosComplement(raw: bigint, length: number, isSigned: boolean): bigint {
  if (!isSigned) {
    return raw;
  }
  const signBit = 1n << BigInt(length - 1);
  if ((raw & signBit) === 0n) {
    return raw;
  }
  return raw - (1n << BigInt(length));
}

/** Convert a raw bit field into its physical value through the DBC scale and offset. */
export function scaleRawValue(raw: bigint, signal: DbcSignalDef): number {
  const scaled = Number(raw) * signal.scale + signal.offset;
  if (!Number.isFinite(scaled)) {
    throw new DecodeError(`signal "${signal.name}" produced a non-finite value`);
  }
  return scaled;
}

/** Decode one signal definition from a frame. */
export function decodeSignal(frame: CanFrame, signal: DbcSignalDef): DecodedSignal {
  const raw = extractRawSignal(frame, signal);
  const value = scaleRawValue(raw, signal);
  return { name: signal.name, rawValue: Number(raw), value, unit: signal.unit };
}

/** Decode every signal of a message from a frame. */
export function decodeSignals(message: DbcMessageDef, frame: CanFrame): DecodedSignal[] {
  assertFrame(message, frame);
  return message.signals.map((signal) => decodeSignal(frame, signal));
}

/**
 * SAE J1850 CRC-8: polynomial 0x1D, init 0xFF, xorout 0xFF, computed most
 * significant bit first (check value 0x4B for the ASCII digits "123456789").
 * The checksum covers every payload byte before `to`.
 */
export function computeSaeJ1850Crc8(
  payload: readonly number[],
  from = 0,
  to = payload.length,
): number {
  if (from < 0 || to > payload.length || from > to) {
    throw new ValidationError(`invalid CRC-8 window ${from}..${to} for ${payload.length} bytes`);
  }
  let crc = 0xff;
  for (let index = from; index < to; index += 1) {
    const byte = payload[index];
    if (byte === undefined) {
      throw new ValidationError(`CRC-8 window ${from}..${to} escapes the payload`);
    }
    crc ^= byte & 0xff;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ CRC8_POLYNOMIAL) & 0xff : (crc << 1) & 0xff;
    }
  }
  return (crc ^ 0xff) & 0xff;
}

/** True when the frame's CRC-8 byte matches the recomputed checksum. */
export function isFrameCrcValid(frame: CanFrame, crcByteIndex: number): boolean {
  const expected = computeSaeJ1850Crc8(frame.data.slice(0, crcByteIndex));
  return frame.data[crcByteIndex] === expected;
}
