#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "can_dbc_decoder.hpp"
#include "mini_json.hpp"

#ifndef CAN_VECTORS_PATH
#error "CAN_VECTORS_PATH must point at tests/fixtures/can_vectors.json"
#endif

namespace {

using drivepulse::Anomaly;
using drivepulse::AnomalyCode;
using drivepulse::AnomalyWatchdog;
using drivepulse::CanFrame;
using drivepulse::DbcDatabase;
using drivepulse::DecodedSignal;
using drivepulse::MessageDef;
using drivepulse::PpsEntry;
using drivepulse::WatchdogConfig;
using drivepulse::WatchdogObservation;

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

std::vector<std::uint8_t> read_bytes(const mini_json::Value& value) {
  std::vector<std::uint8_t> bytes;
  bytes.reserve(value.size());
  for (std::size_t index = 0; index < value.size(); ++index) {
    bytes.push_back(static_cast<std::uint8_t>(value.at(index).as_number()));
  }
  return bytes;
}

CanFrame read_frame(const mini_json::Value& value) {
  CanFrame frame;
  frame.id = static_cast<std::uint32_t>(value.at("id").as_number());
  frame.data = read_bytes(value.at("data"));
  const auto& timestamp = value.fields.find("timestampMs");
  if (timestamp != value.fields.end()) {
    frame.timestamp_ms = static_cast<std::int64_t>(timestamp->second.as_number());
  }
  return frame;
}

std::optional<int> read_counter(const MessageDef& message, const CanFrame& frame) {
  const auto decoded = drivepulse::decode_signals(message, frame);
  for (const auto& signal : decoded) {
    if (signal.name == "RollingCounter") {
      return static_cast<int>(std::lround(signal.raw_value));
    }
  }
  return std::nullopt;
}

bool read_crc_valid(const MessageDef& message, const CanFrame& frame) {
  for (const auto& signal : message.signals) {
    if (signal.name == "Crc8") {
      return drivepulse::is_frame_crc_valid(frame, static_cast<std::size_t>(signal.start_bit / 8));
    }
  }
  return true;
}

WatchdogObservation observation_of(const MessageDef& message, const CanFrame& frame) {
  WatchdogObservation observation;
  observation.message_id = frame.id;
  observation.timestamp_ms = frame.timestamp_ms;
  observation.crc_valid = read_crc_valid(message, frame);
  observation.counter = read_counter(message, frame);
  for (const auto& signal : drivepulse::decode_signals(message, frame)) {
    observation.values[signal.name] = signal.value;
  }
  return observation;
}

std::vector<std::string> codes_of(const std::vector<Anomaly>& anomalies) {
  std::vector<std::string> codes;
  codes.reserve(anomalies.size());
  for (const auto& anomaly : anomalies) {
    codes.push_back(drivepulse::to_string(anomaly.code));
  }
  return codes;
}

std::string join(const std::vector<std::string>& values) {
  std::string joined;
  for (std::size_t index = 0; index < values.size(); ++index) {
    if (index != 0) {
      joined += ",";
    }
    joined += values[index];
  }
  return joined;
}

WatchdogConfig read_watchdog_config(const mini_json::Value& value) {
  WatchdogConfig config;
  const auto& period = value.fields.find("expectedPeriodMs");
  if (period != value.fields.end()) {
    config.expected_period_ms = period->second.as_number();
  }
  const auto& factor = value.fields.find("timeoutFactor");
  if (factor != value.fields.end()) {
    config.timeout_factor = factor->second.as_number();
  }
  const auto& jump = value.fields.find("maxCounterJump");
  if (jump != value.fields.end()) {
    config.max_counter_jump = static_cast<int>(jump->second.as_number());
  }
  const auto& slew = value.fields.find("maxSlewPerMs");
  if (slew != value.fields.end()) {
    config.max_slew_per_ms = slew->second.as_number();
  }
  const auto& signals = value.fields.find("slewSignals");
  if (signals != value.fields.end()) {
    for (std::size_t index = 0; index < signals->second.size(); ++index) {
      config.slew_signals.push_back(signals->second.at(index).as_string());
    }
  }
  return config;
}

std::string build_pps_text(const CanFrame& frame, const MessageDef& message,
                           const std::vector<DecodedSignal>& signals,
                           const std::vector<Anomaly>& anomalies, bool crc_valid) {
  std::vector<PpsEntry> entries;
  entries.push_back(PpsEntry{"ts", 'n', drivepulse::format_number(static_cast<double>(frame.timestamp_ms))});
  entries.push_back(PpsEntry{"msgId", 'n', drivepulse::format_number(static_cast<double>(message.id))});
  for (const auto& signal : signals) {
    entries.push_back(PpsEntry{signal.name, 'n', drivepulse::format_number(signal.value)});
  }
  entries.push_back(PpsEntry{"crcValid", 'b', crc_valid ? "true" : "false"});
  entries.push_back(PpsEntry{"anomalies", 's', join(codes_of(anomalies))});
  return drivepulse::encode_pps_delta("telemetry", entries);
}

void test_crc8_check_value() {
  const std::vector<std::uint8_t> digits = {'1', '2', '3', '4', '5', '6', '7', '8', '9'};
  const auto crc = drivepulse::compute_crc8(digits, 0, digits.size());
  check(crc == 0x4b, "SAE J1850 CRC-8 check value is 0x4B");
}

void test_decode_cases(const DbcDatabase& database, const mini_json::Value& document) {
  const auto& cases = document.at("cases");
  for (std::size_t index = 0; index < cases.size(); ++index) {
    const auto& test_case = cases.at(index);
    const std::string name = test_case.at("name").as_string();
    const CanFrame frame = read_frame(test_case.at("frame"));
    const MessageDef* message = database.message(frame.id);
    check(message != nullptr, name + ": the DBC has the frame's message");
    if (message == nullptr) {
      continue;
    }

    const auto& expect = test_case.at("expect");
    const bool crc_valid = read_crc_valid(*message, frame);
    check(crc_valid == expect.at("crcValid").as_bool(), name + ": CRC validity");

    const auto signals = drivepulse::decode_signals(*message, frame);
    const auto& expected_signals = expect.at("signals");
    for (const auto& signal : signals) {
      const auto& expected = expected_signals.fields.find(signal.name);
      check(expected != expected_signals.fields.end(), name + ": expected signal " + signal.name);
      if (expected != expected_signals.fields.end()) {
        const double delta = std::abs(expected->second.as_number() - signal.value);
        check(delta < 1e-9, name + ": " + signal.name + " decodes bit-exactly");
      }
    }

    WatchdogConfig config;
    config.expected_period_ms = 20.0;
    config.timeout_factor = 3.0;
    config.max_counter_jump = 1;
    config.max_slew_per_ms = 2.5;
    config.slew_signals = {"VehicleSpeed"};

    AnomalyWatchdog watchdog(config);
    const auto& prior = test_case.at("priorFrames");
    for (std::size_t prior_index = 0; prior_index < prior.size(); ++prior_index) {
      const CanFrame prior_frame = read_frame(prior.at(prior_index));
      const MessageDef* prior_message = database.message(prior_frame.id);
      check(prior_message != nullptr, name + ": the DBC has the prior frame's message");
      if (prior_message != nullptr) {
        watchdog.observe(observation_of(*prior_message, prior_frame));
      }
    }
    const auto anomalies = watchdog.observe(observation_of(*message, frame));
    const auto& expected_codes = expect.at("anomalies");
    std::vector<std::string> expected_list;
    for (std::size_t code_index = 0; code_index < expected_codes.size(); ++code_index) {
      expected_list.push_back(expected_codes.at(code_index).as_string());
    }
    check(codes_of(anomalies) == expected_list, name + ": anomaly codes match");

    const std::string pps = build_pps_text(frame, *message, signals, anomalies, crc_valid);
    check(pps == expect.at("ppsText").as_string(), name + ": PPS delta text matches");
  }
}

void test_watchdog_cases(const DbcDatabase& database, const mini_json::Value& document) {
  const auto& watchdog_fixture = document.at("watchdog");
  const WatchdogConfig config = read_watchdog_config(watchdog_fixture.at("config"));
  const auto& cases = watchdog_fixture.at("cases");
  for (std::size_t index = 0; index < cases.size(); ++index) {
    const auto& test_case = cases.at(index);
    const std::string name = test_case.at("name").as_string();
    AnomalyWatchdog watchdog(config);
    std::vector<std::string> codes;
    const auto& steps = test_case.at("steps");
    for (std::size_t step_index = 0; step_index < steps.size(); ++step_index) {
      const auto& step = steps.at(step_index);
      const std::string type = step.at("type").as_string();
      const auto timestamp_ms = static_cast<std::int64_t>(step.at("timestampMs").as_number());
      if (type == "tick") {
        for (const auto& code : codes_of(watchdog.tick(timestamp_ms))) {
          codes.push_back(code);
        }
        continue;
      }
      const auto message_id = static_cast<std::uint32_t>(step.at("id").as_number());
      const MessageDef* message = database.message(message_id);
      check(message != nullptr, name + ": the DBC has the step's message");
      if (message == nullptr) {
        continue;
      }
      CanFrame frame;
      frame.id = message_id;
      frame.data = read_bytes(step.at("data"));
      frame.timestamp_ms = timestamp_ms;
      for (const auto& code : codes_of(watchdog.observe(observation_of(*message, frame)))) {
        codes.push_back(code);
      }
    }
    const auto& expected = test_case.at("expect");
    std::vector<std::string> expected_list;
    for (std::size_t code_index = 0; code_index < expected.size(); ++code_index) {
      expected_list.push_back(expected.at(code_index).as_string());
    }
    check(codes == expected_list, name + ": watchdog codes match");
  }
}

void test_legacy_bit_lengths(const DbcDatabase& database) {
  const MessageDef* message = database.message(768);
  check(message != nullptr, "POWERTRAIN_LONG is in the fixture DBC");
  if (message == nullptr) {
    return;
  }
  const auto* signal = message->signal("Odometer64");
  check(signal != nullptr, "POWERTRAIN_LONG carries Odometer64");
  if (signal == nullptr) {
    return;
  }
  CanFrame frame;
  frame.id = 768;
  frame.data = {0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x00, 0x00};
  check(drivepulse::extract_raw_unsigned(frame, *signal) == 2199023255551ULL,
        "a 64-bit signal survives extraction");
}

drivepulse::SignalDef parse_single_motorola_signal(const std::string& signal_line) {
  const DbcDatabase database =
      drivepulse::parse_dbc("BU_: ENGINE\n\nBO_ 1 STD: 8 ENGINE\n " + signal_line + "\n");
  const MessageDef* message = database.message(1);
  if (message == nullptr || message->signals.empty()) {
    throw std::runtime_error("no signal parsed from \"" + signal_line + "\"");
  }
  return message->signals.front();
}

void test_motorola_standard_semantics() {
  CanFrame frame;
  frame.id = 1;
  frame.data = {0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 0xf0};

  const auto speed = parse_single_motorola_signal("SG_ Speed16 : 7|16@0+ (1,0) [0|65535] \"\" BRAKE");
  check(drivepulse::extract_raw_unsigned(frame, speed) == 0x1234ULL,
        "Motorola 7|16@0+ spans bytes 0-1 and decodes 12 34 as 0x1234");

  const auto byte2 = parse_single_motorola_signal("SG_ Byte2 : 23|8@0+ (1,0) [0|255] \"\" BRAKE");
  check(drivepulse::extract_raw_unsigned(frame, byte2) == 0x56ULL,
        "Motorola 23|8@0+ is byte 2 and decodes as 0x56");

  const auto wrap = parse_single_motorola_signal("SG_ Wrap12 : 3|12@0+ (1,0) [0|4095] \"\" BRAKE");
  const std::vector<int> expected_wrap = {3, 2, 1, 0, 15, 14, 13, 12, 11, 10, 9, 8};
  check(drivepulse::signal_bit_positions(wrap) == expected_wrap,
        "Motorola 3|12@0+ walks the sawtooth from byte 0 into byte 1");
  check(drivepulse::extract_raw_unsigned(frame, wrap) == 0x234ULL,
        "Motorola 3|12@0+ decodes bits 3..0 of byte 0 then byte 1 as 0x234");

  CanFrame negative;
  negative.id = 1;
  negative.data = {0xff, 0x38};
  const auto signed16 =
      parse_single_motorola_signal("SG_ Signed16 : 7|16@0- (1,0) [-32768|32767] \"\" BRAKE");
  check(drivepulse::extract_raw_signed(negative, signed16) == -200,
        "Motorola 7|16@0- sign-extends ff 38 to -200");

  bool rejected = false;
  try {
    parse_single_motorola_signal("SG_ Late : 56|8@0+ (1,0) [0|255] \"\" BRAKE");
  } catch (const std::runtime_error&) {
    rejected = true;
  }
  check(rejected, "Motorola 56|8@0+ overruns an 8 byte message and is rejected");
}

}  // namespace

int main() {
  try {
    test_crc8_check_value();
    test_motorola_standard_semantics();
    const std::string text = read_file(CAN_VECTORS_PATH);
    const auto document = mini_json::parse(text);
    const DbcDatabase database = drivepulse::parse_dbc(document.at("dbc").as_string());
    test_decode_cases(database, document);
    test_watchdog_cases(database, document);
    test_legacy_bit_lengths(database);
  } catch (const std::exception& error) {
    std::cerr << "FAILED: " << error.what() << "\n";
    return 1;
  }
  if (failures != 0) {
    std::cerr << failures << " assertion(s) failed\n";
    return 1;
  }
  std::cout << "can_decoder_parity: all golden vectors match\n";
  return 0;
}
