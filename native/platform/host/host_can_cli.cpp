// Portable host CLI: decode one CAN frame against a DBC and print the decoded
// signals, the detected anomalies and the QNX PPS delta document.
//
//   host_can_cli --dbc drive.dbc --id 0x100 15 22 4a 26 f6 56 69 00
//
// Replay mode runs a frame file through the same decoder and AnomalyWatchdog as
// the QNX PPS daemon, on a simulated clock (no real sleeping):
//
//   host_can_cli --replay frames.txt --dbc drive.dbc

#include <cstdint>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#if defined(_WIN32)
#include <fcntl.h>
#include <io.h>
#endif

#include "can_dbc_decoder.hpp"
#include "replay_parser.hpp"
#include "replay_session.hpp"

namespace {

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) {
    throw std::runtime_error("cannot open " + path);
  }
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

std::uint8_t parse_byte(const std::string& raw) {
  const auto value = std::stoul(raw, nullptr, 16);
  if (value > 0xff) {
    throw std::runtime_error("byte out of range: " + raw);
  }
  return static_cast<std::uint8_t>(value);
}

std::string json_escape(const std::string& text) {
  std::string escaped;
  for (const char character : text) {
    if (character == '"' || character == '\\') {
      escaped.push_back('\\');
    }
    escaped.push_back(character);
  }
  return escaped;
}

// The replay clock is simulated: sleeping only advances `now_ms_`, so the output
// is the same on every run. The daemon plugs a real clock into the same loop.
class SimulatedReplayEnv {
 public:
  SimulatedReplayEnv(const drivepulse::DbcDatabase& database, drivepulse::AnomalyWatchdog& watchdog)
      : database_(database), watchdog_(watchdog) {}

  void sleep_ms(int milliseconds) { now_ms_ += milliseconds; }

  std::int64_t now_ms() const { return now_ms_; }

  int tick(std::int64_t now_ms) {
    const auto timeouts = watchdog_.tick(now_ms);
    std::cout << drivepulse::format_replay_timeouts(timeouts);
    return static_cast<int>(timeouts.size());
  }

  int frame(int number, const drivepulse::ReplayFrame& replay, std::int64_t now_ms) {
    drivepulse::CanFrame frame;
    frame.id = replay.id;
    frame.data = replay.bytes;
    frame.timestamp_ms = now_ms;
    const drivepulse::FrameOutcome outcome = drivepulse::process_frame(database_, frame, watchdog_);
    std::cout << drivepulse::format_replay_frame(number, frame.id, outcome);
    return static_cast<int>(outcome.anomalies.size());
  }

 private:
  const drivepulse::DbcDatabase& database_;
  drivepulse::AnomalyWatchdog& watchdog_;
  std::int64_t now_ms_ = 0;
};

int run_replay_file(const std::string& dbc_path, const std::string& replay_path) {
#if defined(_WIN32)
  // Keep the output byte-identical to the QNX run: LF line endings, no CRLF translation.
  _setmode(_fileno(stdout), _O_BINARY);
#endif
  const drivepulse::DbcDatabase database = drivepulse::parse_dbc(read_file(dbc_path));
  const drivepulse::ReplayParseResult parsed = drivepulse::parse_replay_text(read_file(replay_path));
  if (!parsed.ok()) {
    std::cerr << "host_can_cli: " << replay_path << ": " << parsed.error << "\n";
    return 1;
  }
  drivepulse::AnomalyWatchdog watchdog(drivepulse::standard_watchdog_config());
  SimulatedReplayEnv env(database, watchdog);
  const drivepulse::ReplayStats stats =
      drivepulse::run_replay(parsed.frames, drivepulse::kWatchdogTickIntervalMs, env);
  std::cout << drivepulse::format_replay_done(stats);
  return 0;
}

constexpr const char* kUsage =
    "usage: host_can_cli --dbc <file.dbc> --id <hex id> [hex bytes...]\n"
    "       host_can_cli --replay <frames.txt> --dbc <file.dbc>\n";

}  // namespace

int main(int argc, char** argv) {
  try {
    std::string dbc_path;
    std::string id_text;
    std::string replay_path;
    std::vector<std::uint8_t> data;
    for (int index = 1; index < argc; ++index) {
      const std::string argument = argv[index];
      if (argument == "--dbc" && index + 1 < argc) {
        dbc_path = argv[++index];
        continue;
      }
      if (argument == "--id" && index + 1 < argc) {
        id_text = argv[++index];
        continue;
      }
      if (argument == "--replay" && index + 1 < argc) {
        replay_path = argv[++index];
        continue;
      }
      if (argument == "--help") {
        std::cout << kUsage;
        return 0;
      }
      data.push_back(parse_byte(argument));
    }
    if (!replay_path.empty()) {
      if (dbc_path.empty()) {
        std::cerr << kUsage;
        return 2;
      }
      return run_replay_file(dbc_path, replay_path);
    }
    if (dbc_path.empty() || id_text.empty() || data.empty()) {
      std::cerr << kUsage;
      return 2;
    }

    const drivepulse::DbcDatabase database = drivepulse::parse_dbc(read_file(dbc_path));
    drivepulse::CanFrame frame;
    frame.id = static_cast<std::uint32_t>(std::stoul(id_text, nullptr, 16));
    frame.data = data;

    const drivepulse::MessageDef* message = database.message(frame.id);
    if (message == nullptr) {
      std::cerr << "no DBC message for CAN id 0x" << std::hex << frame.id << "\n";
      return 1;
    }

    bool crc_valid = true;
    for (const auto& signal : message->signals) {
      if (signal.name == "Crc8") {
        crc_valid = drivepulse::is_frame_crc_valid(frame, static_cast<std::size_t>(signal.start_bit / 8));
      }
    }

    const auto signals = drivepulse::decode_signals(*message, frame);
    drivepulse::AnomalyWatchdog watchdog(drivepulse::WatchdogConfig{});
    drivepulse::WatchdogObservation observation;
    observation.message_id = frame.id;
    observation.timestamp_ms = frame.timestamp_ms;
    observation.crc_valid = crc_valid;
    for (const auto& signal : signals) {
      observation.values[signal.name] = signal.value;
    }
    const auto anomalies = watchdog.observe(observation);

    std::cout << std::fixed << std::setprecision(3);
    std::cout << "{\"messageId\":" << frame.id << ",\"messageName\":\"" << json_escape(message->name)
              << "\",\"crcValid\":" << (crc_valid ? "true" : "false") << ",\"signals\":[";
    for (std::size_t index = 0; index < signals.size(); ++index) {
      if (index != 0) {
        std::cout << ",";
      }
      std::cout << "{\"name\":\"" << json_escape(signals[index].name)
                << "\",\"value\":" << signals[index].value << ",\"unit\":\""
                << json_escape(signals[index].unit) << "\"}";
    }
    std::cout << "],\"anomalies\":[";
    for (std::size_t index = 0; index < anomalies.size(); ++index) {
      if (index != 0) {
        std::cout << ",";
      }
      std::cout << "\"" << drivepulse::to_string(anomalies[index].code) << "\"";
    }
    std::cout << "]}\n";

    std::vector<drivepulse::PpsEntry> entries;
    entries.push_back(
        drivepulse::PpsEntry{"ts", 'n', drivepulse::format_number(static_cast<double>(frame.timestamp_ms))});
    entries.push_back(
        drivepulse::PpsEntry{"msgId", 'n', drivepulse::format_number(static_cast<double>(frame.id))});
    for (const auto& signal : signals) {
      entries.push_back(drivepulse::PpsEntry{signal.name, 'n', drivepulse::format_number(signal.value)});
    }
    entries.push_back(drivepulse::PpsEntry{"crcValid", 'b', crc_valid ? "true" : "false"});
    std::string codes;
    for (std::size_t index = 0; index < anomalies.size(); ++index) {
      if (index != 0) {
        codes += ",";
      }
      codes += drivepulse::to_string(anomalies[index].code);
    }
    entries.push_back(drivepulse::PpsEntry{"anomalies", 's', codes});
    std::cout << drivepulse::encode_pps_delta("telemetry", entries) << "\n";
    return 0;
  } catch (const std::exception& error) {
    std::cerr << "host_can_cli: " << error.what() << "\n";
    return 1;
  }
}
