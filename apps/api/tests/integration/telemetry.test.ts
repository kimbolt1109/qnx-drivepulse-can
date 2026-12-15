import type { Server } from "node:http";

import { computeSaeJ1850Crc8 } from "@drivepulse/can-core";
import { describe, expect, it } from "vitest";

import { createApp } from "@/app";

async function withServer(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const server: Server = createApp();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("expected the server to bind a TCP port");
  }
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

interface SignalBody {
  readonly name: string;
  readonly value: number;
}

interface AnomalyBody {
  readonly code: string;
}

interface DecodeResultBody {
  readonly messageId: number;
  readonly crcValid: boolean;
  readonly signals: readonly SignalBody[];
  readonly anomalies: readonly AnomalyBody[];
  readonly ppsText: string;
}

interface DecodeResponseBody {
  readonly results: readonly DecodeResultBody[];
  readonly ppsText: string;
}

interface ScenarioBody {
  readonly name: string;
  readonly frameCount: number;
  readonly injectedAnomalies: readonly string[];
}

interface StreamStepBody {
  readonly atMs: number;
  readonly messageName: string;
  readonly crcValid: boolean;
  readonly signals: readonly SignalBody[];
  readonly anomalies: readonly AnomalyBody[];
  readonly ppsText: string;
}

function driveStatusFrame(options: {
  readonly speedKmh: number;
  readonly rpm: number;
  readonly gear: number;
  readonly coolantC: number;
  readonly counter: number;
  readonly spoofed?: boolean;
}): number[] {
  const speedRaw = Math.round(options.speedKmh / 0.01);
  const rpmRaw = Math.round(options.rpm / 0.25);
  const coolantRaw = options.coolantC + 40;
  const data = [
    speedRaw & 0xff,
    (speedRaw >> 8) & 0xff,
    rpmRaw & 0xff,
    (rpmRaw >> 8) & 0xff,
    ((coolantRaw & 0x0f) << 4) | ((options.gear + 3) & 0x0f),
    ((options.counter & 0x0f) << 4) | ((coolantRaw >> 4) & 0x0f),
    0,
    0,
  ];
  data[6] = computeSaeJ1850Crc8(data.slice(0, 6));
  if (options.spoofed === true) {
    data[6] = data[6] ^ 0xff;
  }
  return data;
}

function signalValue(
  result: { readonly signals: readonly SignalBody[] } | undefined,
  name: string,
): number | undefined {
  return result?.signals.find((signal) => signal.name === name)?.value;
}

function parseSseSteps(body: string): StreamStepBody[] {
  return body
    .split("\n\n")
    .filter((chunk) => chunk.includes("event: telemetry"))
    .map((chunk) => {
      const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
      if (dataLine === undefined) {
        throw new Error(`SSE chunk without data: ${chunk}`);
      }
      return JSON.parse(dataLine.slice("data: ".length)) as StreamStepBody;
    });
}

describe("GET /api/v1/health", () => {
  it("reports the service as healthy with its scenario count", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/health`);
      const body = (await response.json()) as {
        status: string;
        service: string;
        scenarios: number;
      };

      expect(response.status).toBe(200);
      expect(body.status).toBe("ok");
      expect(body.service).toBe("@drivepulse/api");
      expect(body.scenarios).toBeGreaterThanOrEqual(4);
    });
  });

  it("also answers on the short /health alias", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/health`);
      expect(response.status).toBe(200);
    });
  });
});

describe("GET /api/v1/scenarios", () => {
  it("lists the four built-in driving scenarios", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/scenarios`);
      const body = (await response.json()) as { scenarios: readonly ScenarioBody[] };
      const names = body.scenarios.map((scenario) => scenario.name);

      expect(response.status).toBe(200);
      expect(names).toEqual([
        "city-cruise",
        "highway-acceleration",
        "can-spoof-attack",
        "ecu-dropout",
      ]);
      const spoof = body.scenarios.find((scenario) => scenario.name === "can-spoof-attack");
      expect(spoof?.injectedAnomalies).toEqual(["CRC_MISMATCH"]);
    });
  });
});

describe("POST /api/v1/decode", () => {
  it("decodes a valid drive status frame", async () => {
    await withServer(async (baseUrl) => {
      const frame = driveStatusFrame({
        speedKmh: 87.25,
        rpm: 2450.5,
        gear: 3,
        coolantC: 71,
        counter: 5,
      });
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frames: [{ id: 256, data: frame, timestampMs: 1000 }] }),
      });
      const body = (await response.json()) as DecodeResponseBody;
      const result = body.results[0];

      expect(response.status).toBe(200);
      expect(result?.crcValid).toBe(true);
      expect(result?.anomalies).toEqual([]);
      expect(signalValue(result, "VehicleSpeed")).toBe(87.25);
      expect(body.ppsText).toContain("\nVehicleSpeed:n:87.250\n");
      expect(result?.ppsText).toContain("msgId:n:256");
    });
  });

  it("returns only the PPS deltas of the current request, not earlier requests", async () => {
    await withServer(async (baseUrl) => {
      const post = async (timestampMs: number): Promise<DecodeResponseBody> => {
        const response = await fetch(`${baseUrl}/api/v1/decode`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            frames: [
              {
                id: 256,
                data: driveStatusFrame({
                  speedKmh: 50,
                  rpm: 1500,
                  gear: 2,
                  coolantC: 80,
                  counter: 1,
                }),
                timestampMs,
              },
            ],
          }),
        });
        return (await response.json()) as DecodeResponseBody;
      };

      await post(1111);
      const second = await post(2222);

      expect(second.ppsText).toContain("ts:n:2222");
      expect(second.ppsText).not.toContain("ts:n:1111");
      expect(second.ppsText.match(/@telemetry/g)).toHaveLength(1);
    });
  });

  it("flags a spoofed CRC-8 frame", async () => {
    await withServer(async (baseUrl) => {
      const frame = driveStatusFrame({
        speedKmh: 60,
        rpm: 2000,
        gear: 3,
        coolantC: 90,
        counter: 2,
        spoofed: true,
      });
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frames: [{ id: 256, data: frame }] }),
      });
      const body = (await response.json()) as DecodeResponseBody;
      const codes = body.results[0]?.anomalies.map((anomaly) => anomaly.code);

      expect(response.status).toBe(200);
      expect(body.results[0]?.crcValid).toBe(false);
      expect(codes).toEqual(["CRC_MISMATCH"]);
    });
  });

  it("decodes against a caller supplied DBC", async () => {
    await withServer(async (baseUrl) => {
      const dbcText = `BU_: ENGINE
BO_ 256 DRIVE_STATUS: 8 ENGINE
 SG_ VehicleSpeed : 0|16@1+ (0.01,0) [0|320] "km/h" ENGINE`;
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dbcText,
          frames: [{ id: 256, data: [0x15, 0x22, 0, 0, 0, 0, 0, 0] }],
        }),
      });
      const body = (await response.json()) as DecodeResponseBody;

      expect(response.status).toBe(200);
      expect(body.results[0]?.signals.map((signal) => signal.name)).toEqual(["VehicleSpeed"]);
      expect(signalValue(body.results[0], "VehicleSpeed")).toBe(87.25);
    });
  });

  it("returns 400 for an empty frame batch", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frames: [] }),
      });

      expect(response.status).toBe(400);
    });
  });

  it("returns 400 for a frame outside the DBC", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ frames: [{ id: 999, data: [0, 0, 0, 0, 0, 0, 0, 0] }] }),
      });

      expect(response.status).toBe(400);
    });
  });

  it("returns 400 for malformed JSON", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      });

      expect(response.status).toBe(400);
    });
  });

  it("returns 400 for a malformed DBC", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/decode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dbcText: "BO_ broken",
          frames: [{ id: 256, data: [0, 0, 0, 0, 0, 0, 0, 0] }],
        }),
      });

      expect(response.status).toBe(400);
    });
  });
});

describe("GET /api/v1/stream", () => {
  it("replays a bounded scenario as server-sent events", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?scenario=city-cruise&once=true`);
      const steps = parseSseSteps(await response.text());

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      expect(steps.length).toBe(60);
      expect(steps[0]?.messageName).toBe("DRIVE_STATUS");
      expect(signalValue(steps[0], "VehicleSpeed")).toBe(30);
      expect(steps[0]?.ppsText).toContain("@telemetry");
    });
  });

  it("surfaces the spoofed frames of the attack scenario", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?scenario=can-spoof-attack&once=true`);
      const steps = parseSseSteps(await response.text());
      const codes = steps.flatMap((step) => step.anomalies.map((anomaly) => anomaly.code));

      expect(response.status).toBe(200);
      expect(codes).toContain("CRC_MISMATCH");
      expect(steps.some((step) => !step.crcValid)).toBe(true);
    });
  });

  it("surfaces the ECU timeout of the dropout scenario", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?scenario=ecu-dropout&once=true`);
      const steps = parseSseSteps(await response.text());
      const codes = steps.flatMap((step) => step.anomalies.map((anomaly) => anomaly.code));

      expect(response.status).toBe(200);
      expect(codes).toContain("ECU_TIMEOUT");
    });
  });

  it("supports a bounded replay through ?limit=", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?scenario=city-cruise&limit=5`);
      const steps = parseSseSteps(await response.text());

      expect(response.status).toBe(200);
      expect(steps).toHaveLength(5);
    });
  });

  it("returns 404 for an unknown scenario", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?scenario=nowhere&once=true`);

      expect(response.status).toBe(404);
    });
  });

  it("returns 400 when the scenario parameter is missing", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/stream?once=true`);

      expect(response.status).toBe(400);
    });
  });
});

describe("HTTP edge", () => {
  it("returns 404 for an unknown path", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/unknown`);
      expect(response.status).toBe(404);
    });
  });

  it("answers the CORS preflight", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/decode`, { method: "OPTIONS" });

      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    });
  });

  it("adds the CORS header to normal responses", async () => {
    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/v1/scenarios`);

      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    });
  });
});
