#include <cstdint>
#include <fstream>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

#include "can_dbc_decoder.hpp"
#include "mini_json.hpp"
#include "replay_parser.hpp"
#include "replay_session.hpp"

#ifndef CAN_VECTORS_PATH
#error "CAN_VECTORS_PATH must point at tests/fixtures/can_vectors.json"
#endif

namespace {

using drivepulse::FrameOutcome;
using drivepulse::ReplayFrame;

int failures = 0;

void check(bool condition, const std::string& what) {
  if (!condition) {
    std::cerr << "FAILED: " << what << "\n";
    ++failures;
  }
}

std::string read_file(const std::string& path) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) {
    throw std::runtime_error("cannot open " + path);
  }
  std::ostringstream buffer;
  buffer << stream.rdbuf();
  return buffer.str();
}

ReplayFrame make_frame(std::int64_t delay_ms, std::uint32_t id, std::vector<std::uint8_t> bytes) {
  ReplayFrame frame;
  frame.delay_ms = delay_ms;
  frame.id = id;
  frame.bytes = std::move(bytes);
  return frame;
}

// Records the loop's calls; ticks and frames do no decoding.
struct RecordingEnv {
  std::vector<int> sleeps;
  std::vector<std::int64_t> tick_times;
  std::vector<int> frame_numbers;
  std::int64_t now = 0;

  void sleep_ms(int milliseconds) {
    sleeps.push_back(milliseconds);
    now += milliseconds;
  }
  std::int64_t now_ms() const { return now; }
  int tick(std::int64_t now_ms) {
    tick_times.push_back(now_ms);
    return 0;
  }
  int frame(int number, const ReplayFrame&, std::int64_t) {
    frame_numbers.push_back(number);
    return 1;
  }
};

// The host CLI's shape: simulated clock plus the real decoder and watchdog.
struct DecodingEnv {
  DecodingEnv(const drivepulse::DbcDatabase& db, drivepulse::AnomalyWatchdog& dog)
      : database(db), watchdog(dog) {}

  const drivepulse::DbcDatabase& database;
  drivepulse::AnomalyWatchdog& watchdog;
  std::string output;
  std::int64_t now = 0;

  void sleep_ms(int milliseconds) { now += milliseconds; }
  std::int64_t now_ms() const { return now; }
  int tick(std::int64_t now_ms) {
    const auto timeouts = watchdog.tick(now_ms);
    output += drivepulse::format_replay_timeouts(timeouts);
    return static_cast<int>(timeouts.size());
  }
  int frame(int number, const ReplayFrame& replay, std::int64_t now_ms) {
    drivepulse::CanFrame frame;
    frame.id = replay.id;
    frame.data = replay.bytes;
    frame.timestamp_ms = now_ms;
    const FrameOutcome outcome = drivepulse::process_frame(database, frame, watchdog);
    output += drivepulse::format_replay_frame(number, frame.id, outcome);
    return static_cast<int>(outcome.anomalies.size());
  }
};

void test_loop_chunks_delays_and_ticks_each_chunk() {
  RecordingEnv env;
  const std::vector<ReplayFrame> frames = {make_frame(0, 1, {0}), make_frame(50, 1, {0}),
                                           make_frame(20, 1, {0}), make_frame(5, 1, {0})};
  const drivepulse::ReplayStats stats = drivepulse::run_replay(frames, 20, env);
  const std::vector<int> expected_sleeps = {20, 20, 10, 20, 5};
  check(env.sleeps == expected_sleeps, "delays are slept in chunks of at most 20 ms");
  const std::vector<std::int64_t> expected_ticks = {20, 40, 50, 70, 75};
  check(env.tick_times == expected_ticks, "the watchdog ticks after every chunk, on the clock after the chunk");
  const std::vector<int> expected_numbers = {1, 2, 3, 4};
  check(env.frame_numbers == expected_numbers, "frames are numbered from 1");
  check(stats.frames == 4, "frame count");
  check(stats.anomaly_events == 4, "anomaly events from frame handlers are summed");
}

void test_frame_text_matches_the_golden_vector(const drivepulse::DbcDatabase& database) {
  drivepulse::AnomalyWatchdog watchdog(drivepulse::standard_watchdog_config());
  drivepulse::CanFrame frame;
  frame.id = 256;
  frame.data = {0x15, 0x22, 0x4a, 0x26, 0xf6, 0x56, 0x69, 0x00};
  const FrameOutcome good = drivepulse::process_frame(database, frame, watchdog);
  const std::string expected_good =
      "frame 7 id=0x100 crc=ok anomalies=-\n"
      "  VehicleSpeed=87.250\n"
      "  EngineRpm=2450.500\n"
      "  Gear=3\n"
      "  CoolantTemp=71\n"
      "  RollingCounter=5\n"
      "  Crc8=105\n";
  check(drivepulse::format_replay_frame(7, frame.id, good) == expected_good,
        "a valid frame prints the exact text");

  frame.data[6] = 150;  // fixture "spoofed CRC" byte
  frame.timestamp_ms = 20;
  frame.data[5] = 0x66;  // counter 6, so only the CRC is wrong
  const FrameOutcome bad = drivepulse::process_frame(database, frame, watchdog);
  const std::string bad_text = drivepulse::format_replay_frame(8, frame.id, bad);
  check(bad_text.rfind("frame 8 id=0x100 crc=bad anomalies=CRC_MISMATCH\n", 0) == 0,
        "a corrupted CRC prints crc=bad and CRC_MISMATCH, got: " + bad_text);

  frame.id = 0x555;
  const FrameOutcome unknown = drivepulse::process_frame(database, frame, watchdog);
  check(drivepulse::format_replay_frame(9, frame.id, unknown) ==
            "frame 9 id=0x555 unknown (no DBC message)\n",
        "an id missing from the DBC prints the unknown line");

  frame.id = 256;
  frame.data = {0x15};
  const FrameOutcome dropped = drivepulse::process_frame(database, frame, watchdog);
  check(dropped.status == drivepulse::FrameStatus::Dropped, "a frame shorter than the DBC needs is dropped");
  check(drivepulse::format_replay_frame(10, frame.id, dropped).rfind("frame 10 id=0x100 dropped: ", 0) == 0,
        "a dropped frame prints the reason");
}

void test_silence_becomes_ecu_timeout_through_tick(const drivepulse::DbcDatabase& database) {
  drivepulse::AnomalyWatchdog watchdog(drivepulse::standard_watchdog_config());
  DecodingEnv env(database, watchdog);
  // Counter 5, then silence of 200 ms, then counter 6 (CRC 0x..: recomputed by the real code below).
  drivepulse::CanFrame second;
  second.id = 256;
  second.data = {0x15, 0x22, 0x4a, 0x26, 0xf6, 0x66, 0x00, 0x00};
  second.data[6] = drivepulse::compute_crc8(second.data, 0, 6);
  const std::vector<ReplayFrame> frames = {
      make_frame(0, 256, {0x15, 0x22, 0x4a, 0x26, 0xf6, 0x56, 0x69, 0x00}),
      make_frame(200, 256, second.data),
  };
  const drivepulse::ReplayStats stats =
      drivepulse::run_replay(frames, drivepulse::kWatchdogTickIntervalMs, env);
  const std::size_t timeout_at = env.output.find("timeout id=0x100 anomalies=ECU_TIMEOUT\n");
  const std::size_t second_frame_at = env.output.find("frame 2 id=0x100");
  check(timeout_at != std::string::npos, "silence over 60 ms raises ECU_TIMEOUT through tick(): " + env.output);
  check(second_frame_at != std::string::npos && timeout_at < second_frame_at,
        "the timeout is printed before the frame that ends the silence");
  const std::size_t first_code_at = env.output.find("ECU_TIMEOUT", timeout_at);
  check(first_code_at != std::string::npos &&
            env.output.find("ECU_TIMEOUT", first_code_at + 1) == std::string::npos,
        "ECU_TIMEOUT is announced once, not on every tick");
  check(stats.frames == 2 && stats.anomaly_events == 1, "stats: 2 frames, 1 anomaly event");
  check(drivepulse::format_replay_done(stats) == "replay done: 2 frames, 1 anomaly events\n",
        "the final line has the documented shape");
}

}  // namespace

int main() {
  try {
    const auto document = mini_json::parse(read_file(CAN_VECTORS_PATH));
    const drivepulse::DbcDatabase database = drivepulse::parse_dbc(document.at("dbc").as_string());
    test_loop_chunks_delays_and_ticks_each_chunk();
    test_frame_text_matches_the_golden_vector(database);
    test_silence_becomes_ecu_timeout_through_tick(database);
  } catch (const std::exception& error) {
    std::cerr << "FAILED: " << error.what() << "\n";
    return 1;
  }
  if (failures != 0) {
    std::cerr << failures << " assertion(s) failed\n";
    return 1;
  }
  std::cout << "replay_session: all checks passed\n";
  return 0;
}
