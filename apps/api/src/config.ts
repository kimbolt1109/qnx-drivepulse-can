import { LOG_LEVELS, type LogLevel } from "./lib/logger";

export type { LogLevel };

export interface Config {
  readonly port: number;
  readonly logLevel: LogLevel;
  readonly ppsOutputPath?: string;
}

function parsePort(rawPort: string): number {
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`APP_PORT must be an integer between 0 and 65535, got "${rawPort}"`);
  }
  return port;
}

function parseLogLevel(rawLevel: string): LogLevel {
  const level = LOG_LEVELS.find((candidate) => candidate === rawLevel);
  if (level === undefined) {
    throw new Error(`APP_LOG_LEVEL must be one of ${LOG_LEVELS.join(", ")}, got "${rawLevel}"`);
  }
  return level;
}

/** The one module allowed to read environment variables. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawPpsPath = env.APP_PPS_OUTPUT_PATH?.trim();
  return {
    port: parsePort(env.APP_PORT ?? "3001"),
    logLevel: parseLogLevel(env.APP_LOG_LEVEL ?? "info"),
    ...(rawPpsPath === undefined || rawPpsPath === "" ? {} : { ppsOutputPath: rawPpsPath }),
  };
}
