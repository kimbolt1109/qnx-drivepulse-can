/**
 * The whole public domain vocabulary of DrivePulse: CAN frames, the Vector DBC
 * subset this project understands, decoded signals, automotive anomalies and the
 * QNX PPS delta wire form. Types only — behaviour lives in the sibling modules.
 */

export type ByteOrder = "intel" | "motorola";

export interface CanFrame {
  readonly id: number;
  readonly data: readonly number[];
  readonly timestampMs?: number;
}

export interface DbcSignalDef {
  readonly name: string;
  readonly startBit: number;
  readonly length: number;
  readonly byteOrder: ByteOrder;
  readonly isSigned: boolean;
  readonly scale: number;
  readonly offset: number;
  readonly min: number;
  readonly max: number;
  readonly unit: string;
  readonly receivers: readonly string[];
}

export interface DbcMessageDef {
  readonly id: number;
  readonly name: string;
  readonly dlc: number;
  readonly sender: string;
  readonly signals: readonly DbcSignalDef[];
}

export interface DbcDatabase {
  readonly nodes: readonly string[];
  readonly messages: readonly DbcMessageDef[];
}

export interface DecodedSignal {
  readonly name: string;
  readonly rawValue: number;
  readonly value: number;
  readonly unit: string;
}

export type CanAnomalyCode = "CRC_MISMATCH" | "COUNTER_JUMP" | "ECU_TIMEOUT" | "SLEW_EXCEEDED";

export interface CanAnomaly {
  readonly code: CanAnomalyCode;
  readonly messageId: number;
  readonly signal?: string;
  readonly detail: string;
}

export type PpsValueKind = "number" | "boolean" | "string";

export type PpsValue = number | boolean | string;

export interface PpsEntry {
  readonly key: string;
  readonly kind: PpsValueKind;
  readonly value: PpsValue;
}

export interface PpsDeltaDocument {
  readonly channel: string;
  readonly entries: readonly PpsEntry[];
}

export interface DecodedFrameResult {
  readonly messageId: number;
  readonly messageName: string;
  readonly timestampMs: number;
  readonly crcValid: boolean;
  readonly signals: readonly DecodedSignal[];
  readonly anomalies: readonly CanAnomaly[];
  readonly ppsDelta: PpsDeltaDocument;
}

export const TELEMETRY_CHANNEL = "telemetry";
