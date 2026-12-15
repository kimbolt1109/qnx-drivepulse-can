import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeEventSource } from "@/test/fakeEventSource";

import {
  createFallbackDriver,
  createSseDriver,
  type TelemetryDriver,
  type TelemetryHandlers,
  type TelemetryStep,
} from "./useTelemetryStream";

function stepAt(atMs: number): TelemetryStep {
  return {
    atMs,
    messageId: 256,
    messageName: "DRIVE_STATUS",
    crcValid: true,
    hex: "100 00",
    counter: 0,
    signals: [],
    anomalies: [],
    ppsText: "@telemetry",
  };
}

function recorder() {
  const calls = {
    steps: [] as TelemetryStep[],
    statuses: [] as string[],
    errors: [] as string[],
  };
  const handlers: TelemetryHandlers = {
    onStep: (step) => {
      calls.steps.push(step);
    },
    onStatus: (status) => {
      calls.statuses.push(status);
    },
    onError: (message) => {
      calls.errors.push(message);
    },
  };
  return { calls, handlers };
}

function ssePayload(atMs: number): string {
  return JSON.stringify({
    atMs,
    hex: "100 00",
    messageId: 256,
    messageName: "DRIVE_STATUS",
    crcValid: true,
    signals: [{ name: "RollingCounter", rawValue: 3, value: 3, unit: "" }],
    anomalies: [],
    ppsText: "@telemetry",
  });
}

function latestSource(): FakeEventSource {
  const source = FakeEventSource.instances[FakeEventSource.instances.length - 1];
  if (source === undefined) {
    throw new Error("the driver did not open an EventSource");
  }
  return source;
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.reset();
});

describe("createSseDriver", () => {
  it("requests the bounded stream of the selected scenario", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { handlers } = recorder();

    createSseDriver("http://api.test").start(handlers, "can-spoof-attack");

    expect(latestSource().url).toBe(
      "http://api.test/api/v1/stream?scenario=can-spoof-attack&once=true",
    );
  });

  it("treats the end of a replay that delivered frames as completion, not an error", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { calls, handlers } = recorder();
    createSseDriver("http://api.test").start(handlers, "city-cruise");
    const source = latestSource();

    source.emit("open");
    source.emit("telemetry", ssePayload(0));
    source.emit("telemetry", ssePayload(20));
    source.emit("error");

    expect(calls.steps.map((step) => step.atMs)).toEqual([0, 20]);
    expect(calls.steps[0]?.counter).toBe(3);
    expect(calls.statuses).toEqual(["live"]);
    expect(calls.errors).toEqual([]);
    expect(source.closed).toBe(true);
  });

  it("reports an error and goes offline when the stream fails before any frame", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { calls, handlers } = recorder();
    createSseDriver("http://api.test").start(handlers, "city-cruise");

    latestSource().emit("error");

    expect(calls.errors).toEqual(["could not reach the telemetry API"]);
    expect(calls.statuses).toEqual(["offline"]);
    expect(calls.steps).toEqual([]);
  });

  it("reports an error when the browser has no EventSource", () => {
    vi.stubGlobal("EventSource", undefined);
    const { calls, handlers } = recorder();

    createSseDriver("http://api.test").start(handlers, "city-cruise");

    expect(calls.errors).toHaveLength(1);
    expect(calls.errors[0]).toMatch(/EventSource/);
  });

  it("closes the stream when the cockpit stops it", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const { handlers } = recorder();

    const stop = createSseDriver("http://api.test").start(handlers, "city-cruise");
    stop();

    expect(latestSource().closed).toBe(true);
  });
});

describe("createFallbackDriver", () => {
  function fakeDriver(label: string, run: (handlers: TelemetryHandlers) => void) {
    const stop = vi.fn();
    const start = vi.fn<TelemetryDriver["start"]>((handlers) => {
      run(handlers);
      return stop;
    });
    const driver: TelemetryDriver = { label, start };
    return { driver, start, stop };
  }

  it("switches to the fallback when the primary fails before delivering a frame", () => {
    const primary = fakeDriver("primary", (handlers) => {
      handlers.onError("down");
      handlers.onStatus("offline");
    });
    const fallback = fakeDriver("fallback", (handlers) => {
      handlers.onStatus("live");
      handlers.onStep(stepAt(0));
    });
    const { calls, handlers } = recorder();

    createFallbackDriver(primary.driver, fallback.driver).start(handlers, "ecu-dropout");

    expect(fallback.start).toHaveBeenCalledWith(handlers, "ecu-dropout");
    expect(calls.steps.map((step) => step.atMs)).toEqual([0]);
    expect(calls.statuses).toEqual(["live"]);
    expect(calls.errors).toEqual([]);
  });

  it("keeps the primary and surfaces its error once it has delivered frames", () => {
    const primary = fakeDriver("primary", (handlers) => {
      handlers.onStep(stepAt(0));
      handlers.onError("stream broke");
    });
    const fallback = fakeDriver("fallback", () => undefined);
    const { calls, handlers } = recorder();

    createFallbackDriver(primary.driver, fallback.driver).start(handlers, "city-cruise");

    expect(fallback.start).not.toHaveBeenCalled();
    expect(calls.errors).toEqual(["stream broke"]);
  });

  it("stops both drivers when the cockpit stops the stream", () => {
    const primary = fakeDriver("primary", (handlers) => handlers.onError("down"));
    const fallback = fakeDriver("fallback", () => undefined);
    const { handlers } = recorder();

    const stop = createFallbackDriver(primary.driver, fallback.driver).start(
      handlers,
      "city-cruise",
    );
    stop();

    expect(primary.stop).toHaveBeenCalledTimes(1);
    expect(fallback.stop).toHaveBeenCalledTimes(1);
  });
});
