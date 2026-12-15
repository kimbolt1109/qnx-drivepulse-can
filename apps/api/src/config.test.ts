import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("defaults the port to 3001 and the log level to info", () => {
    expect(loadConfig({})).toEqual({ port: 3001, logLevel: "info" });
  });

  it("reads an integer port from APP_PORT", () => {
    expect(loadConfig({ APP_PORT: "8080" })).toMatchObject({ port: 8080 });
  });

  it("rejects a non-numeric APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "not-a-port" })).toThrow(/APP_PORT/);
  });

  it("rejects an out-of-range APP_PORT", () => {
    expect(() => loadConfig({ APP_PORT: "70000" })).toThrow(/APP_PORT/);
  });

  it("reads the log level from APP_LOG_LEVEL", () => {
    expect(loadConfig({ APP_LOG_LEVEL: "debug" }).logLevel).toBe("debug");
    expect(loadConfig({ APP_LOG_LEVEL: "error" }).logLevel).toBe("error");
  });

  it("rejects an unknown APP_LOG_LEVEL", () => {
    expect(() => loadConfig({ APP_LOG_LEVEL: "verbose" })).toThrow(/APP_LOG_LEVEL/);
  });

  it("leaves ppsOutputPath undefined when APP_PPS_OUTPUT_PATH is unset or blank", () => {
    expect(loadConfig({}).ppsOutputPath).toBeUndefined();
    expect(loadConfig({ APP_PPS_OUTPUT_PATH: "   " }).ppsOutputPath).toBeUndefined();
  });

  it("reads the optional PPS output path", () => {
    expect(loadConfig({ APP_PPS_OUTPUT_PATH: "C:/tmp/telemetry.pps" }).ppsOutputPath).toBe(
      "C:/tmp/telemetry.pps",
    );
  });
});
