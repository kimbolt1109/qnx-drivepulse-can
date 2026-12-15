import { createApp } from "./app";
import { loadConfig } from "./config";
import { TelemetryService } from "./domain/telemetryService";
import { PpsFileSink } from "./infrastructure/ppsFileSink";
import { ScenarioReplaySource } from "./infrastructure/scenarioReplaySource";
import { createLogger } from "./lib/logger";

const config = loadConfig();
const logger = createLogger(config.logLevel);
const source = new ScenarioReplaySource();
const sink = new PpsFileSink(config.ppsOutputPath);
const service = new TelemetryService(source, sink);
const server = createApp({ service, logger });

server.listen(config.port, () => {
  logger.info("@drivepulse/api listening", {
    port: config.port,
    ppsOutputPath: config.ppsOutputPath ?? "memory",
  });
});
