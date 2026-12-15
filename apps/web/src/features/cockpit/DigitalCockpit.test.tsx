import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FakeEventSource } from "@/test/fakeEventSource";

import { DigitalCockpit } from "./DigitalCockpit";
import { createLocalDriver } from "./useTelemetryStream";

const API_BASE_URL = "http://127.0.0.1:1";

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.reset();
});

describe("DigitalCockpit default stream", () => {
  it("falls back to the local replay when the API is unreachable", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.script = (source) => source.emit("error");

    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} />);

    await waitFor(() => expect(screen.getByTestId("speed-gauge")).toHaveTextContent("35.5"));
    expect(screen.getByText(/live · city-cruise/)).toBeInTheDocument();
    expect(screen.queryByText(/could not reach/)).not.toBeInTheDocument();
    expect(screen.getByTestId("pps-panel")).toHaveTextContent("VehicleSpeed:n:35.500");
  });

  it("shows a finished API replay without an error", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.script = (source) => {
      source.emit("open");
      source.emit(
        "telemetry",
        JSON.stringify({
          atMs: 0,
          hex: "100 00",
          messageId: 256,
          messageName: "DRIVE_STATUS",
          crcValid: true,
          signals: [
            { name: "VehicleSpeed", rawValue: 4200, value: 42, unit: "km/h" },
            { name: "EngineRpm", rawValue: 8000, value: 2000, unit: "rpm" },
          ],
          anomalies: [],
          ppsText: "@telemetry\nVehicleSpeed:n:42",
        }),
      );
      source.emit("error");
    };

    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} />);

    await waitFor(() => expect(screen.getByTestId("speed-gauge")).toHaveTextContent("42.0"));
    expect(screen.getByText(/live · city-cruise/)).toBeInTheDocument();
    expect(screen.queryByText(/could not reach/)).not.toBeInTheDocument();
  });
});

describe("DigitalCockpit", () => {
  it("renders the live speed, RPM and battery gauges", () => {
    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} driver={createLocalDriver()} />);

    expect(screen.getByTestId("speed-gauge")).toHaveTextContent("35.5");
    expect(screen.getByTestId("rpm-gauge")).toHaveTextContent("1365");
    expect(screen.getByTestId("gear-gauge")).toHaveTextContent("2");
    expect(screen.getByTestId("coolant-gauge")).toHaveTextContent("88");
    expect(screen.getByTestId("battery-gauge")).toHaveTextContent("93");
  });

  it("shows the red CAN anomaly annunciator for injected spoofed frames", () => {
    render(
      <DigitalCockpit
        apiBaseUrl={API_BASE_URL}
        driver={createLocalDriver()}
        scenario="can-spoof-attack"
      />,
    );

    const banner = screen.getByRole("alert");

    expect(banner).toHaveTextContent("CAN ANOMALY");
    expect(banner).toHaveTextContent("CRC_MISMATCH");
    expect(screen.getAllByText("crc bad").length).toBeGreaterThan(0);
  });

  it("renders the QNX PPS delta wire panel", () => {
    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} driver={createLocalDriver()} />);

    const panel = screen.getByTestId("pps-panel");

    expect(panel).toHaveTextContent("@telemetry");
    expect(panel).toHaveTextContent("msgId:n:256");
    expect(panel).toHaveTextContent("VehicleSpeed:n:35.500");
  });

  it("keeps the anomaly annunciator hidden while the bus is healthy", () => {
    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} driver={createLocalDriver()} />);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("switches scenario and replays the new feed", async () => {
    const user = userEvent.setup();
    render(<DigitalCockpit apiBaseUrl={API_BASE_URL} driver={createLocalDriver()} />);

    await user.click(screen.getByRole("button", { name: "CAN spoofing attack" }));

    expect(screen.getByTestId("can-anomaly-banner")).toHaveTextContent("CRC_MISMATCH");
  });
});
