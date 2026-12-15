import { config } from "@/config";

import {
  COCKPIT_SCENARIOS,
  type TelemetryDriver,
  type TelemetryStep,
  useTelemetryStream,
} from "./useTelemetryStream";

export interface DigitalCockpitProps {
  readonly apiBaseUrl?: string;
  readonly driver?: TelemetryDriver;
  readonly scenario?: string;
}

const panelStyle = {
  background: "linear-gradient(160deg, #12161c, #0a0d11)",
  border: "1px solid #232a33",
  borderRadius: 12,
  padding: 16,
} as const;

const labelStyle = {
  color: "#7c8894",
  fontSize: 11,
  letterSpacing: 1.4,
  textTransform: "uppercase",
} as const;

const valueStyle = {
  color: "#e8eef5",
  fontVariantNumeric: "tabular-nums",
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 30,
  margin: 0,
} as const;

function Gauge({
  label,
  value,
  unit,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly unit: string;
  readonly testId: string;
}) {
  return (
    <section style={panelStyle} aria-label={label}>
      <div style={labelStyle}>{label}</div>
      <p style={valueStyle} data-testid={testId}>
        {value} <span style={{ fontSize: 14, color: "#8fa1b3" }}>{unit}</span>
      </p>
    </section>
  );
}

function FrameRow({ step }: { readonly step: TelemetryStep }) {
  return (
    <li
      data-testid="frame-row"
      style={{
        display: "flex",
        gap: 12,
        justifyContent: "space-between",
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: 12,
        color: step.crcValid ? "#9fb3c6" : "#ff7a7a",
        padding: "2px 0",
      }}
    >
      <span>{step.hex}</span>
      <span>{step.crcValid ? "crc ok" : "crc bad"}</span>
    </li>
  );
}

/**
 * The DrivePulse digital cockpit: live speed, RPM, gear, coolant and battery
 * gauges, a raw CAN frame inspector, red anomaly annunciators and the QNX PPS
 * `/pps/drivepulse/telemetry` delta wire viewer.
 */
export function DigitalCockpit({
  apiBaseUrl = config.apiBaseUrl,
  driver,
  scenario,
}: DigitalCockpitProps) {
  const stream = useTelemetryStream({
    apiBaseUrl,
    ...(driver === undefined ? {} : { driver }),
    ...(scenario === undefined ? {} : { scenario }),
  });
  const latest = stream.frames[stream.frames.length - 1];
  const ppsText = stream.ppsLines.slice(-3).join("\n");

  return (
    <main
      style={{
        display: "grid",
        gap: 16,
        padding: 24,
        background: "#05070a",
        minHeight: "100vh",
        color: "#e8eef5",
        fontFamily: "Inter, system-ui, sans-serif",
      }}
    >
      <header style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
        <h1 style={{ margin: 0, fontSize: 20, letterSpacing: 0.4 }}>DrivePulse QNX</h1>
        <span style={{ color: "#7c8894", fontSize: 12 }}>
          {stream.status} · {stream.scenario}
        </span>
      </header>

      {stream.anomalies.length > 0 ? (
        <div
          role="alert"
          data-testid="can-anomaly-banner"
          style={{
            background: "#3a0d0d",
            border: "1px solid #a32020",
            color: "#ff9c9c",
            borderRadius: 10,
            padding: "10px 14px",
            fontWeight: 600,
            letterSpacing: 1,
          }}
        >
          CAN ANOMALY · {stream.anomalies.map((anomaly) => anomaly.code).join(", ")}
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {COCKPIT_SCENARIOS.map((candidate) => {
          const isActive = candidate.name === stream.scenario;
          return (
            <button
              key={candidate.name}
              type="button"
              aria-pressed={isActive}
              onClick={() => stream.selectScenario(candidate.name)}
              style={{
                background: isActive ? "#1b4b72" : "#12161c",
                color: isActive ? "#dbeaf7" : "#9fb3c6",
                border: "1px solid #232a33",
                borderRadius: 999,
                padding: "6px 14px",
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              {candidate.title}
            </button>
          );
        })}
      </div>

      <div
        style={{
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
        }}
      >
        <Gauge label="Speed" value={stream.speedKmh.toFixed(1)} unit="km/h" testId="speed-gauge" />
        <Gauge label="Engine" value={`${Math.round(stream.rpm)}`} unit="rpm" testId="rpm-gauge" />
        <Gauge label="Gear" value={`${stream.gear}`} unit="" testId="gear-gauge" />
        <Gauge
          label="Coolant"
          value={`${Math.round(stream.coolantTempC)}`}
          unit="°C"
          testId="coolant-gauge"
        />
        <Gauge
          label="Battery"
          value={`${stream.batteryPercent}`}
          unit="% SOC"
          testId="battery-gauge"
        />
      </div>

      <div
        style={{
          display: "grid",
          gap: 12,
          gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
        }}
      >
        <section style={panelStyle} aria-label="CAN frame inspector">
          <div style={labelStyle}>CAN frame inspector</div>
          <p style={{ ...labelStyle, marginTop: 8 }}>
            {latest === undefined ? "waiting for frames" : `${stream.frames.length} frames`}
          </p>
          <ul
            style={{ listStyle: "none", margin: 0, padding: 0, maxHeight: 220, overflowY: "auto" }}
          >
            {stream.frames
              .slice(-12)
              .reverse()
              .map((step) => (
                <FrameRow key={`${step.atMs}-${step.hex}`} step={step} />
              ))}
          </ul>
        </section>

        <section style={panelStyle} aria-label="PPS delta wire viewer">
          <div style={labelStyle}>/pps/drivepulse/telemetry</div>
          <pre
            data-testid="pps-panel"
            style={{
              margin: "8px 0 0",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 11.5,
              lineHeight: 1.5,
              color: "#9fb3c6",
              maxHeight: 220,
              overflowY: "auto",
              whiteSpace: "pre-wrap",
            }}
          >
            {ppsText === "" ? "@telemetry" : ppsText}
          </pre>
        </section>
      </div>

      {stream.errorMessage === undefined ? null : (
        <p style={{ color: "#ff9c9c", fontSize: 12 }}>{stream.errorMessage}</p>
      )}
    </main>
  );
}
