#pragma once

// Portable replay session shared by host_can_cli (simulated clock) and the QNX
// PPS daemon (real clock): one frame through the DBC decoder and the anomaly
// watchdog, the exact stdout text per frame, and the replay loop itself. No OS
// headers, so everything here is compiled and tested on the host.

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <exception>
#include <string>
#include <utility>
#include <vector>

#include "can_dbc_decoder.hpp"
#include "replay_parser.hpp"

namespace drivepulse {

// The silence window is checked at least this often (daemon main loop and replay).
constexpr int kWatchdogTickIntervalMs = 20;

constexpr const char* kCrcSignalName = "Crc8";
constexpr const char* kCounterSignalName = "RollingCounter";

// The same envelope the API and the golden vectors use.
inline WatchdogConfig standard_watchdog_config() {
  WatchdogConfig config;
  config.expected_period_ms = 20.0;
  config.timeout_factor = 3.0;
  config.max_counter_jump = 1;
  config.max_slew_per_ms = 2.5;
  config.slew_signals = {"VehicleSpeed"};
  return config;
}

enum class FrameStatus { Decoded, UnknownId, Dropped };

struct FrameOutcome {
  FrameStatus status = FrameStatus::Decoded;
  bool crc_valid = true;
  std::vector<DecodedSignal> signals;
  std::vector<Anomaly> anomalies;
  std::string error;  // set when status is Dropped
};

/** CRC check, decode and watchdog observation of one frame, as the daemon does it. */
inline FrameOutcome process_frame(const DbcDatabase& database, const CanFrame& frame,
                                  AnomalyWatchdog& watchdog) {
  FrameOutcome outcome;
  const MessageDef* definition = database.message(frame.id);
  if (definition == nullptr) {
    outcome.status = FrameStatus::UnknownId;
    return outcome;
  }
  try {
    const SignalDef* crc_signal = definition->signal(kCrcSignalName);
    outcome.crc_valid =
        crc_signal == nullptr ||
        is_frame_crc_valid(frame, static_cast<std::size_t>(crc_signal->start_bit / 8));
    outcome.signals = decode_signals(*definition, frame);
    WatchdogObservation observation;
    observation.message_id = frame.id;
    observation.timestamp_ms = frame.timestamp_ms;
    observation.crc_valid = outcome.crc_valid;
    for (const auto& signal : outcome.signals) {
      if (signal.name == kCounterSignalName) {
        observation.counter = static_cast<int>(signal.raw_value);
      }
      observation.values[signal.name] = signal.value;
    }
    outcome.anomalies = watchdog.observe(observation);
  } catch (const std::exception& error) {
    outcome.status = FrameStatus::Dropped;
    outcome.error = error.what();
    outcome.signals.clear();
    outcome.anomalies.clear();
  }
  return outcome;
}

inline std::string format_anomaly_codes(const std::vector<Anomaly>& anomalies) {
  std::string codes;
  for (std::size_t index = 0; index < anomalies.size(); ++index) {
    if (index != 0) {
      codes += ",";
    }
    codes += to_string(anomalies[index].code);
  }
  return codes;
}

inline std::string format_can_id(std::uint32_t id) {
  char buffer[16] = {0};
  std::snprintf(buffer, sizeof(buffer), "0x%x", static_cast<unsigned int>(id));
  return buffer;
}

/** The per-frame stdout text; identical on the host and on QNX. */
inline std::string format_replay_frame(int number, std::uint32_t id, const FrameOutcome& outcome) {
  std::string text = "frame " + std::to_string(number) + " id=" + format_can_id(id);
  switch (outcome.status) {
    case FrameStatus::UnknownId:
      return text + " unknown (no DBC message)\n";
    case FrameStatus::Dropped:
      return text + " dropped: " + outcome.error + "\n";
    case FrameStatus::Decoded:
      break;
  }
  const std::string codes = format_anomaly_codes(outcome.anomalies);
  text += std::string(" crc=") + (outcome.crc_valid ? "ok" : "bad") +
          " anomalies=" + (codes.empty() ? "-" : codes) + "\n";
  for (const auto& signal : outcome.signals) {
    text += "  " + signal.name + "=" + format_number(signal.value) + "\n";
  }
  return text;
}

/** One line per anomaly raised by the watchdog tick (ECU_TIMEOUT); no clock values, so it is deterministic. */
inline std::string format_replay_timeouts(const std::vector<Anomaly>& anomalies) {
  std::string text;
  for (const auto& anomaly : anomalies) {
    text += "timeout id=" + format_can_id(anomaly.message_id) +
            " anomalies=" + to_string(anomaly.code) + "\n";
  }
  return text;
}

struct ReplayStats {
  int frames = 0;
  int anomaly_events = 0;
};

inline std::string format_replay_done(const ReplayStats& stats) {
  return "replay done: " + std::to_string(stats.frames) + " frames, " +
         std::to_string(stats.anomaly_events) + " anomaly events\n";
}

/**
 * The replay loop. Before each frame the delay is waited out in chunks of at most
 * `tick_interval_ms`; after every chunk `env.tick(now)` runs the watchdog, exactly
 * like the daemon's main loop. `Env` supplies:
 *   void sleep_ms(int ms);                                   // real sleep or simulated clock
 *   std::int64_t now_ms();
 *   int tick(std::int64_t now_ms);                           // returns anomaly events raised
 *   int frame(int number, const ReplayFrame& frame, std::int64_t now_ms);  // returns anomaly events
 */
template <typename Env>
ReplayStats run_replay(const std::vector<ReplayFrame>& frames, int tick_interval_ms, Env& env) {
  ReplayStats stats;
  const int interval = tick_interval_ms > 0 ? tick_interval_ms : 1;
  for (const ReplayFrame& frame : frames) {
    std::int64_t remaining = frame.delay_ms;
    while (remaining > 0) {
      const int chunk = static_cast<int>(std::min<std::int64_t>(remaining, interval));
      env.sleep_ms(chunk);
      remaining -= chunk;
      stats.anomaly_events += env.tick(env.now_ms());
    }
    ++stats.frames;
    stats.anomaly_events += env.frame(stats.frames, frame, env.now_ms());
  }
  return stats;
}

}  // namespace drivepulse
