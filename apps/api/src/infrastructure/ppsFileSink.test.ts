import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createPpsDelta } from "@drivepulse/can-core";
import { afterEach, describe, expect, it } from "vitest";

import { MAX_HISTORY_DOCUMENTS, PpsFileSink } from "./ppsFileSink";

const directories: string[] = [];

function scratchDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "drivepulse-pps-"));
  directories.push(directory);
  return directory;
}

function documentAt(timestamp: number) {
  return createPpsDelta("telemetry", [{ key: "ts", kind: "number", value: timestamp }]);
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("PpsFileSink", () => {
  it("keeps written documents in memory in wire form", () => {
    const sink = new PpsFileSink();

    sink.write(documentAt(1000));
    sink.write(documentAt(1020));

    expect(sink.history()).toEqual(["@telemetry\nts:n:1000", "@telemetry\nts:n:1020"]);
  });

  it("appends every document to the configured file", () => {
    const path = join(scratchDirectory(), "telemetry.pps");
    const sink = new PpsFileSink(path);

    sink.write(documentAt(1000));
    sink.write(documentAt(1020));

    expect(readFileSync(path, "utf8")).toBe("@telemetry\nts:n:1000\n@telemetry\nts:n:1020\n");
  });

  it("forgets its history on clear without touching the file", () => {
    const path = join(scratchDirectory(), "telemetry.pps");
    const sink = new PpsFileSink(path);
    sink.write(documentAt(1000));

    sink.clear();

    expect(sink.history()).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe("@telemetry\nts:n:1000\n");
  });

  it("bounds the in-memory history to the newest documents", () => {
    const sink = new PpsFileSink();

    for (let index = 0; index < MAX_HISTORY_DOCUMENTS + 5; index += 1) {
      sink.write(documentAt(index));
    }

    const history = sink.history();
    expect(history).toHaveLength(MAX_HISTORY_DOCUMENTS);
    expect(history[0]).toBe("@telemetry\nts:n:5");
    expect(history[history.length - 1]).toBe(`@telemetry\nts:n:${MAX_HISTORY_DOCUMENTS + 4}`);
  });
});
