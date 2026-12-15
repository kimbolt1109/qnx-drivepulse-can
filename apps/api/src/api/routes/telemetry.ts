import { encodePpsDelta, type CanAnomaly, type DecodedSignal } from "@drivepulse/can-core";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { ReplayStep, TelemetryService } from "../../domain/telemetryService";
import { AppError, ValidationError } from "../../lib/errors";
import type { Logger } from "../../lib/logger";

const MAX_BODY_BYTES = 1_000_000;

export type TelemetryRoute = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;

interface FrameBody {
  readonly id: number;
  readonly data: readonly number[];
  readonly timestampMs?: number;
}

interface DecodeBody {
  readonly dbcText?: string;
  readonly frames: readonly FrameBody[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFrame(value: unknown, index: number): FrameBody {
  if (!isRecord(value)) {
    throw new ValidationError(`frames[${index}] must be an object`);
  }
  const { id, data, timestampMs } = value;
  if (typeof id !== "number" || !Number.isInteger(id) || id < 0) {
    throw new ValidationError(`frames[${index}].id must be a non-negative integer`);
  }
  if (
    !Array.isArray(data) ||
    data.some((byte) => typeof byte !== "number" || byte < 0 || byte > 255)
  ) {
    throw new ValidationError(`frames[${index}].data must be an array of bytes (0-255)`);
  }
  if (timestampMs !== undefined && typeof timestampMs !== "number") {
    throw new ValidationError(`frames[${index}].timestampMs must be a number`);
  }
  return {
    id,
    data,
    ...(timestampMs === undefined ? {} : { timestampMs }),
  };
}

function parseDecodeBody(value: unknown): DecodeBody {
  if (!isRecord(value)) {
    throw new ValidationError("request body must be a JSON object");
  }
  const frames = value.frames;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new ValidationError("request body must contain a non-empty frames array");
  }
  const dbcText = value.dbcText;
  if (dbcText !== undefined && typeof dbcText !== "string") {
    throw new ValidationError("dbcText must be a string when present");
  }
  return {
    frames: frames.map((frame, index) => parseFrame(frame, index)),
    ...(dbcText === undefined ? {} : { dbcText }),
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new ValidationError("request body is too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) {
    return;
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function serializeSignal(signal: DecodedSignal): Record<string, unknown> {
  return { name: signal.name, value: signal.value, unit: signal.unit, rawValue: signal.rawValue };
}

function serializeAnomaly(anomaly: CanAnomaly): Record<string, unknown> {
  return {
    code: anomaly.code,
    messageId: anomaly.messageId,
    detail: anomaly.detail,
    ...(anomaly.signal === undefined ? {} : { signal: anomaly.signal }),
  };
}

function serializeStep(step: ReplayStep): Record<string, unknown> {
  return {
    atMs: step.atMs,
    hex: step.hex,
    messageId: step.result.messageId,
    messageName: step.result.messageName,
    timestampMs: step.result.timestampMs,
    crcValid: step.result.crcValid,
    signals: step.result.signals.map(serializeSignal),
    anomalies: step.result.anomalies.map(serializeAnomaly),
    ppsText: encodePpsDelta(step.result.ppsDelta),
  };
}

function streamSteps(
  req: IncomingMessage,
  res: ServerResponse,
  service: TelemetryService,
  scenario: string,
  once: boolean,
  limit: number | undefined,
): void {
  const steps = service.buildSteps(scenario);
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
  });
  res.write(": drivepulse telemetry stream\n\n");

  const writeStep = (step: ReplayStep): void => {
    res.write(`event: telemetry\ndata: ${JSON.stringify(serializeStep(step))}\n\n`);
  };

  if (once) {
    const bounded = limit === undefined ? steps : steps.slice(0, limit);
    for (const step of bounded) {
      writeStep(step);
    }
    res.end();
    return;
  }

  let cursor = 0;
  const nextDelay = (): number => {
    const current = steps[cursor];
    const following = steps[cursor + 1];
    return current === undefined || following === undefined ? 20 : following.atMs - current.atMs;
  };
  let timer: NodeJS.Timeout | undefined;
  const schedule = (): void => {
    timer = setTimeout(
      () => {
        if (res.writableEnded) {
          return;
        }
        const current = steps[cursor];
        if (current === undefined) {
          res.end();
          return;
        }
        writeStep(current);
        cursor = (cursor + 1) % steps.length;
        if (limit !== undefined && cursor === 0) {
          res.end();
          return;
        }
        schedule();
      },
      Math.max(1, nextDelay()),
    );
  };
  req.on("close", () => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
  schedule();
}

/** Routes for the DrivePulse HTTP edge: health, scenarios, decode and SSE replay. */
export function createTelemetryRouter(service: TelemetryService, logger: Logger): TelemetryRoute {
  return async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    try {
      if (req.method === "GET" && (path === "/health" || path === "/api/v1/health")) {
        sendJson(res, 200, {
          status: "ok",
          service: "@drivepulse/api",
          scenarios: service.listScenarios().length,
        });
        return true;
      }
      if (req.method === "GET" && path === "/api/v1/scenarios") {
        sendJson(res, 200, { scenarios: service.listScenarios() });
        return true;
      }
      if (req.method === "POST" && path === "/api/v1/decode") {
        const body = parseDecodeBody(JSON.parse(await readBody(req)) as unknown);
        const response = service.decode({ ...body });
        sendJson(res, 200, {
          results: response.results.map((result) => ({
            messageId: result.messageId,
            messageName: result.messageName,
            timestampMs: result.timestampMs,
            crcValid: result.crcValid,
            signals: result.signals.map(serializeSignal),
            anomalies: result.anomalies.map(serializeAnomaly),
            ppsText: encodePpsDelta(result.ppsDelta),
          })),
          ppsText: response.ppsText,
        });
        return true;
      }
      if (req.method === "GET" && path === "/api/v1/stream") {
        const scenario = url.searchParams.get("scenario") ?? "";
        if (scenario === "") {
          throw new ValidationError("the stream route needs a ?scenario= parameter");
        }
        const rawLimit = url.searchParams.get("limit");
        const limit = rawLimit === null ? undefined : Number(rawLimit);
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
          throw new ValidationError("?limit= must be a positive integer");
        }
        const once = url.searchParams.get("once") === "true" || limit !== undefined;
        streamSteps(req, res, service, scenario, once, limit);
        logger.info("telemetry stream opened", { scenario, once });
        return true;
      }
      return false;
    } catch (error) {
      if (error instanceof AppError) {
        sendJson(res, error.statusCode, { error: error.message });
        return true;
      }
      if (error instanceof SyntaxError) {
        sendJson(res, 400, { error: "request body must be valid JSON" });
        return true;
      }
      logger.error("unhandled telemetry route error", { message: String(error) });
      sendJson(res, 500, { error: "internal server error" });
      return true;
    }
  };
}
