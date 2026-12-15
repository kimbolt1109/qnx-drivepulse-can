import { appendFileSync } from "node:fs";

import { encodePpsDelta, type PpsDeltaDocument } from "@drivepulse/can-core";

import type { PpsSinkPort } from "../domain/telemetryService";

/** The in-memory history keeps only the newest documents so a long-running server stays bounded. */
export const MAX_HISTORY_DOCUMENTS = 1000;

/**
 * Publishes PPS delta documents to memory, and to a file when
 * `APP_PPS_OUTPUT_PATH` is set: the same delta stream the QNX daemon will
 * write to `/pps/drivepulse/telemetry`.
 */
export class PpsFileSink implements PpsSinkPort {
  private readonly documents: string[] = [];

  constructor(private readonly path?: string) {}

  write(document: PpsDeltaDocument): void {
    const text = encodePpsDelta(document);
    this.documents.push(text);
    if (this.documents.length > MAX_HISTORY_DOCUMENTS) {
      this.documents.shift();
    }
    if (this.path !== undefined) {
      appendFileSync(this.path, `${text}\n`, "utf8");
    }
  }

  history(): readonly string[] {
    return [...this.documents];
  }

  clear(): void {
    this.documents.length = 0;
  }
}
