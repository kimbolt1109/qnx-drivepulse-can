import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { createTelemetryRouter } from "./api/routes/telemetry";
import { TelemetryService } from "./domain/telemetryService";
import { PpsFileSink } from "./infrastructure/ppsFileSink";
import { ScenarioReplaySource } from "./infrastructure/scenarioReplaySource";
import { silentLogger, type Logger } from "./lib/logger";

export interface AppOptions {
  readonly service?: TelemetryService;
  readonly logger?: Logger;
}

const CORS_HEADERS: Readonly<Record<string, string>> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

function applyCors(res: ServerResponse): void {
  for (const [header, value] of Object.entries(CORS_HEADERS)) {
    res.setHeader(header, value);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

/**
 * The HTTP app factory. Tests boot it on port 0, the entrypoint also passes the
 * wired service; without one it builds the simulator source and file sink itself.
 */
export function createApp(options: AppOptions = {}): Server {
  const logger = options.logger ?? silentLogger;
  const service =
    options.service ?? new TelemetryService(new ScenarioReplaySource(), new PpsFileSink());
  const route = createTelemetryRouter(service, logger);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    applyCors(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    const handled = await route(req, res);
    if (!handled && !res.writableEnded) {
      sendJson(res, 404, { error: "not found" });
    }
  };

  return createServer((req, res) => {
    void handle(req, res);
  });
}
