// QNX 8.0 PPS daemon: reads raw CAN frames from /dev/can0, decodes them with
// the same C++ core as the host CLI (mirrored by the TypeScript package), and
// publishes the full attribute set per frame to /pps/drivepulse/telemetry.
// Anomalies are announced through slog2f.
//
// Build it with the QNX SDP 8.0 toolchain:
//   mkdir -p build-qnx8 && cd build-qnx8
//   cmake -DCMAKE_TOOLCHAIN_FILE=../cmake/qnx8-toolchain.cmake ..
//   make
//
// Usage: qnx_pps_daemon [drivepulse.dbc] [--replay frames.txt] [--pps-path file]
// With --replay the frames of a text file (core/replay_parser.hpp) are fed through
// the same decode, watchdog and PPS path instead of /dev/can0, so the daemon can
// be shown in a QEMU VM that has no CAN device. The daemon exits 0 at end of file.
// --pps-path overrides /pps/drivepulse/telemetry, e.g. a plain file on a target that
// has no PPS service mounted (the SDP 8.0.6 sysroot ships no PPS service or libpps).

#include <algorithm>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <exception>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include "can_dbc_decoder.hpp"
#include "replay_parser.hpp"
#include "replay_session.hpp"

#if defined(__QNXNTO__)

#include <fcntl.h>
#include <poll.h>
#include <sys/slog2.h>
#include <time.h>
#include <unistd.h>

namespace {

constexpr const char* kCanDevice = "/dev/can0";
constexpr const char* kPpsPath = "/pps/drivepulse/telemetry";
// The silence window is checked at least this often, so a dead ECU is announced
// even while no frame arrives.
constexpr int kTickIntervalMs = drivepulse::kWatchdogTickIntervalMs;

struct RawCanMessage {
  std::uint32_t id;
  std::uint8_t length;
  std::uint8_t data[8];
};

slog2_buffer_t g_log_buffer = nullptr;

bool register_log_buffer() {
  slog2_buffer_set_config_t config{};
  config.buffer_set_name = "drivepulse";
  config.num_buffers = 1;
  config.verbosity_level = SLOG2_INFO;
  config.buffer_config[0].buffer_name = "anomalies";
  config.buffer_config[0].num_pages = 2;
  return slog2_register(&config, &g_log_buffer, 0) == 0;
}

std::int64_t monotonic_ms() {
  timespec now{};
  clock_gettime(CLOCK_MONOTONIC, &now);
  return static_cast<std::int64_t>(now.tv_sec) * 1000 + now.tv_nsec / 1000000;
}

void announce(const drivepulse::Anomaly& anomaly) {
  const std::string where = anomaly.signal.empty() ? "" : " signal " + anomaly.signal;
  slog2f(g_log_buffer, 0, SLOG2_WARNING, "drivepulse: %s on CAN 0x%x%s: %s",
         drivepulse::to_string(anomaly.code), static_cast<unsigned int>(anomaly.message_id),
         where.c_str(), anomaly.detail.c_str());
}

std::string join_codes(const std::vector<drivepulse::Anomaly>& anomalies) {
  std::string codes;
  for (std::size_t index = 0; index < anomalies.size(); ++index) {
    if (index != 0) {
      codes += ",";
    }
    codes += drivepulse::to_string(anomalies[index].code);
  }
  return codes;
}

// The attribute lines are built with the encoder that the parity tests pin to the
// TypeScript codec (core/can_dbc_decoder), not with libpps: the QNX SDP 8.0.6 target
// sysroot has no sys/pps.h or libpps. The lines follow the documented PPS attribute grammar
// (`key:n:1`, `key:b:true`, `key::text`, one per line); that output has not been compared
// byte for byte with libpps, which is not available here.
bool write_entries(int pps_fd, const std::vector<drivepulse::PpsEntry>& entries) {
  if (entries.empty()) {
    return true;
  }
  try {
    std::string text = drivepulse::encode_pps_delta("telemetry", entries);
    // encode_pps_delta() starts with the `@telemetry` channel line used on the wire to the
    // API; a write to a PPS object carries only the attribute lines.
    text.erase(0, text.find('\n') + 1);
    text += "\n";
    return write(pps_fd, text.data(), text.size()) == static_cast<ssize_t>(text.size());
  } catch (const std::exception&) {
    return false;
  }
}

bool publish(int pps_fd, const drivepulse::CanFrame& frame,
             const std::vector<drivepulse::DecodedSignal>& signals, bool crc_valid,
             const std::vector<drivepulse::Anomaly>& anomalies) {
  try {
    std::vector<drivepulse::PpsEntry> entries;
    entries.push_back({"ts", 'n', drivepulse::format_number(static_cast<double>(frame.timestamp_ms))});
    entries.push_back({"msgId", 'n', drivepulse::format_number(static_cast<double>(frame.id))});
    for (const auto& signal : signals) {
      entries.push_back({signal.name, 'n', drivepulse::format_number(signal.value)});
    }
    entries.push_back({"crcValid", 'b', crc_valid ? "true" : "false"});
    entries.push_back({"anomalies", 's', join_codes(anomalies)});
    return write_entries(pps_fd, entries);
  } catch (const std::exception&) {
    return false;
  }
}

bool publish_anomalies(int pps_fd, const std::vector<drivepulse::Anomaly>& anomalies) {
  return write_entries(pps_fd, {{"anomalies", 's', join_codes(anomalies)}});
}

// The same envelope the API and the golden vectors use (shared with the host replay).
drivepulse::WatchdogConfig watchdog_config() { return drivepulse::standard_watchdog_config(); }

// `result`, when given, receives what happened to the frame (replay prints it).
void handle_message(const RawCanMessage& message, const drivepulse::DbcDatabase& database,
                    drivepulse::AnomalyWatchdog& watchdog, int pps_fd, std::int64_t now_ms,
                    drivepulse::FrameOutcome* result = nullptr) {
  drivepulse::CanFrame frame;
  frame.id = message.id;
  frame.timestamp_ms = now_ms;
  const std::size_t length = std::min<std::size_t>(message.length, sizeof(message.data));
  frame.data.assign(message.data, message.data + length);
  drivepulse::FrameOutcome outcome = drivepulse::process_frame(database, frame, watchdog);
  if (outcome.status == drivepulse::FrameStatus::Decoded) {
    for (const auto& anomaly : outcome.anomalies) {
      announce(anomaly);
    }
    publish(pps_fd, frame, outcome.signals, outcome.crc_valid, outcome.anomalies);
  } else if (outcome.status == drivepulse::FrameStatus::Dropped) {
    slog2f(g_log_buffer, 0, SLOG2_ERROR, "drivepulse: dropped CAN 0x%x: %s",
           static_cast<unsigned int>(frame.id), outcome.error.c_str());
  }
  if (result != nullptr) {
    *result = std::move(outcome);
  }
}

// Replay clock: real time. Each frame delay is slept in chunks of at most
// kTickIntervalMs and the watchdog ticks after every chunk, like the live loop in
// main(). Frames go through handle_message(), so PPS and slog2 output are the same
// as for /dev/can0 frames; stdout carries the same text as the host replay.
class DaemonReplayEnv {
 public:
  DaemonReplayEnv(const drivepulse::DbcDatabase& database, drivepulse::AnomalyWatchdog& watchdog,
                  int pps_fd)
      : database_(database), watchdog_(watchdog), pps_fd_(pps_fd) {}

  void sleep_ms(int milliseconds) {
    timespec span{};
    span.tv_sec = milliseconds / 1000;
    span.tv_nsec = static_cast<long>(milliseconds % 1000) * 1000000L;
    // POSIX nanosleep; QNX rounds it up to the system timer tick. Resume after a signal.
    while (nanosleep(&span, &span) != 0 && errno == EINTR) {
    }
  }

  std::int64_t now_ms() const { return monotonic_ms(); }

  int tick(std::int64_t now_ms) {
    const auto timeouts = watchdog_.tick(now_ms);
    for (const auto& anomaly : timeouts) {
      announce(anomaly);
    }
    if (!timeouts.empty()) {
      publish_anomalies(pps_fd_, timeouts);
      std::cout << drivepulse::format_replay_timeouts(timeouts) << std::flush;
    }
    return static_cast<int>(timeouts.size());
  }

  int frame(int number, const drivepulse::ReplayFrame& replay, std::int64_t now_ms) {
    RawCanMessage message{};
    message.id = replay.id;
    message.length = static_cast<std::uint8_t>(
        std::min<std::size_t>(replay.bytes.size(), sizeof(message.data)));
    std::copy(replay.bytes.begin(), replay.bytes.begin() + message.length, message.data);
    drivepulse::FrameOutcome outcome;
    handle_message(message, database_, watchdog_, pps_fd_, now_ms, &outcome);
    std::cout << drivepulse::format_replay_frame(number, replay.id, outcome) << std::flush;
    return static_cast<int>(outcome.anomalies.size());
  }

 private:
  const drivepulse::DbcDatabase& database_;
  drivepulse::AnomalyWatchdog& watchdog_;
  int pps_fd_;
};

int run_replay_file(const std::string& replay_path, const drivepulse::DbcDatabase& database,
                    drivepulse::AnomalyWatchdog& watchdog, int pps_fd) {
  std::ifstream stream(replay_path, std::ios::binary);
  if (!stream) {
    std::cerr << "cannot open " << replay_path << "\n";
    return 1;
  }
  std::stringstream buffer;
  buffer << stream.rdbuf();
  const drivepulse::ReplayParseResult parsed = drivepulse::parse_replay_text(buffer.str());
  if (!parsed.ok()) {
    std::cerr << replay_path << ": " << parsed.error << "\n";
    return 1;
  }
  DaemonReplayEnv env(database, watchdog, pps_fd);
  const drivepulse::ReplayStats stats = drivepulse::run_replay(parsed.frames, kTickIntervalMs, env);
  std::cout << drivepulse::format_replay_done(stats) << std::flush;
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  std::string dbc_path = "drivepulse.dbc";
  std::string replay_path;
  std::string pps_path = kPpsPath;
  bool has_dbc_argument = false;
  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index];
    if (argument == "--replay" || argument == "--pps-path") {
      if (index + 1 >= argc) {
        std::cerr << "usage: qnx_pps_daemon [drivepulse.dbc] [--replay frames.txt] "
                     "[--pps-path file]\n";
        return 2;
      }
      (argument == "--replay" ? replay_path : pps_path) = argv[++index];
    } else if (!has_dbc_argument) {
      dbc_path = argument;
      has_dbc_argument = true;
    }
  }
  const bool replaying = !replay_path.empty();
  std::string dbc_text;
  {
    std::ifstream stream(dbc_path);
    if (!stream) {
      std::cerr << "cannot open " << dbc_path << "\n";
      return 1;
    }
    std::stringstream buffer;
    buffer << stream.rdbuf();
    dbc_text = buffer.str();
  }

  const drivepulse::DbcDatabase database = drivepulse::parse_dbc(dbc_text);
  drivepulse::AnomalyWatchdog watchdog(watchdog_config());

  if (!register_log_buffer()) {
    std::cerr << "slog2_register failed: " << std::strerror(errno) << "\n";
  }
  // Replay mode has no CAN device (a QEMU VM has none), so /dev/can0 is skipped.
  int can_fd = -1;
  if (!replaying) {
    can_fd = open(kCanDevice, O_RDONLY);
    if (can_fd < 0) {
      std::cerr << "cannot open " << kCanDevice << ": " << std::strerror(errno) << "\n";
      return 1;
    }
  }
  const int pps_fd = open(pps_path.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0666);
  if (pps_fd < 0) {
    std::cerr << "cannot open " << pps_path << ": " << std::strerror(errno) << "\n";
    if (can_fd >= 0) {
      close(can_fd);
    }
    return 1;
  }

  if (replaying) {
    const int status = run_replay_file(replay_path, database, watchdog, pps_fd);
    close(pps_fd);
    return status;
  }

  for (;;) {
    pollfd descriptor{};
    descriptor.fd = can_fd;
    descriptor.events = POLLIN;
    const int ready = poll(&descriptor, 1, kTickIntervalMs);
    const std::int64_t now_ms = monotonic_ms();
    if (ready > 0 && (descriptor.revents & POLLIN) != 0) {
      RawCanMessage message{};
      const ssize_t read_bytes = read(can_fd, &message, sizeof(message));
      if (read_bytes == static_cast<ssize_t>(sizeof(message))) {
        handle_message(message, database, watchdog, pps_fd, now_ms);
      }
    }
    const auto timeouts = watchdog.tick(now_ms);
    for (const auto& anomaly : timeouts) {
      announce(anomaly);
    }
    if (!timeouts.empty()) {
      publish_anomalies(pps_fd, timeouts);
    }
  }
}

#else

int main() {
  std::cerr << "qnx_pps_daemon needs the QNX SDP 8.0 toolchain (__QNXNTO__); build it with "
               "native/cmake/qnx8-toolchain.cmake.\n";
  return 0;
}

#endif
