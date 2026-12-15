#include "can_dbc_decoder.hpp"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace drivepulse {
namespace {

constexpr std::uint8_t kCrc8Polynomial = 0x1d;

std::string trim(const std::string& text) {
  const auto first = text.find_first_not_of(" \t\r\n");
  if (first == std::string::npos) {
    return "";
  }
  const auto last = text.find_last_not_of(" \t\r\n");
  return text.substr(first, last - first + 1);
}

bool starts_with(const std::string& text, const std::string& prefix) {
  return text.size() >= prefix.size() && text.compare(0, prefix.size(), prefix) == 0;
}

double parse_number(const std::string& raw, const std::string& context) {
  try {
    std::size_t consumed = 0;
    const double value = std::stod(raw, &consumed);
    if (consumed != raw.size() || !std::isfinite(value)) {
      throw std::runtime_error(context + ": not a finite number, got \"" + raw + "\"");
    }
    return value;
  } catch (const std::invalid_argument&) {
    throw std::runtime_error(context + ": not a number, got \"" + raw + "\"");
  } catch (const std::out_of_range&) {
    throw std::runtime_error(context + ": out of range, got \"" + raw + "\"");
  }
}

int parse_integer(const std::string& raw, const std::string& context) {
  try {
    std::size_t consumed = 0;
    const long long value = std::stoll(raw, &consumed);
    if (consumed != raw.size()) {
      throw std::runtime_error(context + ": not an integer, got \"" + raw + "\"");
    }
    return static_cast<int>(value);
  } catch (const std::invalid_argument&) {
    throw std::runtime_error(context + ": not an integer, got \"" + raw + "\"");
  } catch (const std::out_of_range&) {
    throw std::runtime_error(context + ": out of range, got \"" + raw + "\"");
  }
}

std::string next_token(const std::string& line, std::size_t& cursor) {
  while (cursor < line.size() && std::isspace(static_cast<unsigned char>(line[cursor])) != 0) {
    ++cursor;
  }
  const std::size_t start = cursor;
  while (cursor < line.size() && std::isspace(static_cast<unsigned char>(line[cursor])) == 0) {
    ++cursor;
  }
  return line.substr(start, cursor - start);
}

std::string unwrap(const std::string& token, char open, char close, const std::string& context) {
  if (token.size() < 2 || token.front() != open || token.back() != close) {
    throw std::runtime_error(context + ": malformed \"" + token + "\"");
  }
  return token.substr(1, token.size() - 2);
}

std::string error_at(std::size_t line_number, const std::string& message) {
  return "line " + std::to_string(line_number) + ": " + message;
}

MessageDef parse_message_record(const std::string& line, std::size_t line_number) {
  std::size_t cursor = 3;
  const std::string id_token = next_token(line, cursor);
  std::string name_token = next_token(line, cursor);
  bool has_colon = !name_token.empty() && name_token.back() == ':';
  if (has_colon) {
    name_token.pop_back();
  } else if (next_token(line, cursor) == ":") {
    has_colon = true;
  }
  const std::string dlc_token = next_token(line, cursor);
  const std::string sender = next_token(line, cursor);
  if (id_token.empty() || name_token.empty() || !has_colon || dlc_token.empty() ||
      sender.empty()) {
    throw std::runtime_error(error_at(line_number, "malformed BO_ message definition"));
  }
  MessageDef message;
  message.id = static_cast<std::uint32_t>(parse_integer(id_token, "message id"));
  message.name = name_token;
  message.dlc = parse_integer(dlc_token, "message dlc");
  message.sender = sender;
  return message;
}

SignalDef parse_signal_record(const std::string& line, std::size_t line_number) {
  std::size_t cursor = 3;
  SignalDef signal;
  signal.name = next_token(line, cursor);
  const std::size_t colon = line.find(':', cursor);
  if (signal.name.empty() || colon == std::string::npos) {
    throw std::runtime_error(error_at(line_number, "malformed SG_ signal definition"));
  }
  std::size_t fields = colon + 1;

  const std::string span = next_token(line, fields);
  const std::size_t pipe = span.find('|');
  const std::size_t at = span.find('@');
  if (pipe == std::string::npos || at == std::string::npos || pipe > at) {
    throw std::runtime_error(error_at(line_number, "malformed SG_ bit span"));
  }
  const std::string flags = span.substr(at + 1);
  if (flags.size() < 2) {
    throw std::runtime_error(error_at(line_number, "malformed SG_ byte order"));
  }
  signal.start_bit = parse_integer(span.substr(0, pipe), "startBit");
  signal.length = parse_integer(span.substr(pipe + 1, at - pipe - 1), "length");
  if (signal.start_bit < 0 || signal.length < 1 || signal.length > 64) {
    throw std::runtime_error(error_at(line_number, "invalid SG_ bit span"));
  }
  signal.byte_order = flags[0] == '1' ? ByteOrder::Intel : ByteOrder::Motorola;
  signal.is_signed = flags[1] == '-';

  const std::string scale_inner =
      unwrap(next_token(line, fields), '(', ')', error_at(line_number, "SG_ scale and offset"));
  const std::size_t comma = scale_inner.find(',');
  if (comma == std::string::npos) {
    throw std::runtime_error(error_at(line_number, "malformed SG_ scale and offset"));
  }
  signal.scale = parse_number(scale_inner.substr(0, comma), "scale");
  signal.offset = parse_number(scale_inner.substr(comma + 1), "offset");
  if (signal.scale == 0.0) {
    throw std::runtime_error(error_at(line_number, "SG_ scale must not be zero"));
  }

  const std::string range_inner =
      unwrap(next_token(line, fields), '[', ']', error_at(line_number, "SG_ range"));
  const std::size_t bar = range_inner.find('|');
  if (bar == std::string::npos) {
    throw std::runtime_error(error_at(line_number, "malformed SG_ range"));
  }
  signal.minimum = parse_number(range_inner.substr(0, bar), "min");
  signal.maximum = parse_number(range_inner.substr(bar + 1), "max");

  signal.unit = unwrap(next_token(line, fields), '"', '"', error_at(line_number, "SG_ unit"));
  return signal;
}

}  // namespace

const char* to_string(AnomalyCode code) {
  switch (code) {
    case AnomalyCode::CrcMismatch:
      return "CRC_MISMATCH";
    case AnomalyCode::CounterJump:
      return "COUNTER_JUMP";
    case AnomalyCode::EcuTimeout:
      return "ECU_TIMEOUT";
    case AnomalyCode::SlewExceeded:
      return "SLEW_EXCEEDED";
  }
  return "CRC_MISMATCH";
}

const SignalDef* MessageDef::signal(const std::string& signal_name) const {
  for (const auto& candidate : signals) {
    if (candidate.name == signal_name) {
      return &candidate;
    }
  }
  return nullptr;
}

const MessageDef* DbcDatabase::message(std::uint32_t id) const {
  for (const auto& candidate : messages) {
    if (candidate.id == id) {
      return &candidate;
    }
  }
  return nullptr;
}

std::vector<int> signal_bit_positions(const SignalDef& signal) {
  std::vector<int> positions;
  positions.reserve(static_cast<std::size_t>(signal.length));
  if (signal.byte_order == ByteOrder::Intel) {
    for (int index = 0; index < signal.length; ++index) {
      positions.push_back(signal.start_bit + index);
    }
    return positions;
  }
  // Standard Vector Motorola: the start bit is the signal's MSB in "sawtooth"
  // numbering (`7|16@0+` spans bytes 0-1). Walk down to bit 0 of a byte, then
  // jump to bit 7 of the next byte.
  int position = signal.start_bit;
  for (int index = 0; index < signal.length; ++index) {
    positions.push_back(position);
    position = position % 8 == 0 ? position + 15 : position - 1;
  }
  return positions;
}

bool signal_fits(const SignalDef& signal, int dlc) {
  const auto positions = signal_bit_positions(signal);
  if (positions.empty()) {
    return false;
  }
  const int highest = *std::max_element(positions.begin(), positions.end());
  return highest / 8 < dlc;
}

std::uint64_t extract_raw_unsigned(const CanFrame& frame, const SignalDef& signal) {
  const auto positions = signal_bit_positions(signal);
  std::uint64_t raw = 0;
  for (std::size_t index = 0; index < positions.size(); ++index) {
    const int absolute = positions[index];
    const std::size_t byte_index = static_cast<std::size_t>(absolute / 8);
    if (byte_index >= frame.data.size()) {
      throw std::runtime_error("frame 0x" + std::to_string(frame.id) +
                               " is shorter than the signal needs");
    }
    const std::uint8_t bit = static_cast<std::uint8_t>((frame.data[byte_index] >> (absolute % 8)) & 1u);
    if (signal.byte_order == ByteOrder::Intel) {
      raw |= static_cast<std::uint64_t>(bit) << index;
    } else {
      raw = (raw << 1) | static_cast<std::uint64_t>(bit);
    }
  }
  return raw;
}

std::int64_t extract_raw_signed(const CanFrame& frame, const SignalDef& signal) {
  const std::uint64_t raw = extract_raw_unsigned(frame, signal);
  if (!signal.is_signed || signal.length >= 64) {
    return static_cast<std::int64_t>(raw);
  }
  const std::uint64_t sign_bit = 1ULL << (signal.length - 1);
  if ((raw & sign_bit) == 0) {
    return static_cast<std::int64_t>(raw);
  }
  const std::uint64_t modulus = 1ULL << signal.length;
  return static_cast<std::int64_t>(raw) - static_cast<std::int64_t>(modulus);
}

DecodedSignal decode_signal(const CanFrame& frame, const SignalDef& signal) {
  const std::uint64_t unsigned_raw = extract_raw_unsigned(frame, signal);
  const std::int64_t raw =
      signal.is_signed ? extract_raw_signed(frame, signal) : static_cast<std::int64_t>(unsigned_raw);
  const double value = static_cast<double>(raw) * signal.scale + signal.offset;
  if (!std::isfinite(value)) {
    throw std::runtime_error("signal \"" + signal.name + "\" produced a non-finite value");
  }
  return DecodedSignal{signal.name, static_cast<double>(raw), value, signal.unit};
}

std::vector<DecodedSignal> decode_signals(const MessageDef& message, const CanFrame& frame) {
  std::vector<DecodedSignal> decoded;
  decoded.reserve(message.signals.size());
  for (const auto& signal : message.signals) {
    decoded.push_back(decode_signal(frame, signal));
  }
  return decoded;
}

std::uint8_t compute_crc8(const std::vector<std::uint8_t>& payload, std::size_t from,
                          std::size_t to) {
  if (from > to || to > payload.size()) {
    throw std::runtime_error("invalid CRC-8 window");
  }
  std::uint8_t crc = 0xff;
  for (std::size_t index = from; index < to; ++index) {
    crc ^= payload[index];
    for (int bit = 0; bit < 8; ++bit) {
      crc = (crc & 0x80) != 0 ? static_cast<std::uint8_t>((crc << 1) ^ kCrc8Polynomial)
                              : static_cast<std::uint8_t>(crc << 1);
    }
  }
  return static_cast<std::uint8_t>(crc ^ 0xff);
}

bool is_frame_crc_valid(const CanFrame& frame, std::size_t crc_byte_index) {
  if (crc_byte_index >= frame.data.size()) {
    return false;
  }
  const std::vector<std::uint8_t> prefix(frame.data.begin(),
                                         frame.data.begin() + static_cast<std::ptrdiff_t>(crc_byte_index));
  return frame.data[crc_byte_index] == compute_crc8(prefix, 0, prefix.size());
}

DbcDatabase parse_dbc(const std::string& text) {
  DbcDatabase database;
  std::size_t line_number = 0;
  std::optional<MessageDef> pending;
  std::size_t cursor = 0;

  while (cursor <= text.size()) {
    const std::size_t newline = text.find('\n', cursor);
    const std::string raw_line =
        newline == std::string::npos ? text.substr(cursor) : text.substr(cursor, newline - cursor);
    cursor = newline == std::string::npos ? text.size() + 1 : newline + 1;
    ++line_number;
    const std::string line = trim(raw_line);
    if (line.empty() || starts_with(line, "//")) {
      continue;
    }

    if (starts_with(line, "BO_")) {
      if (pending.has_value()) {
        database.messages.push_back(*pending);
      }
      pending = parse_message_record(line, line_number);
      continue;
    }

    if (starts_with(line, "SG_")) {
      if (!pending.has_value()) {
        throw std::runtime_error(error_at(line_number, "SG_ signal outside of a BO_ message"));
      }
      const SignalDef signal = parse_signal_record(line, line_number);
      if (!signal_fits(signal, pending->dlc)) {
        throw std::runtime_error(error_at(line_number, pending->name + "." + signal.name +
                                                         " overruns its message payload"));
      }
      pending->signals.push_back(signal);
      continue;
    }

    if (starts_with(line, "BU_:")) {
      std::string rest = line.substr(4);
      std::size_t node_cursor = 0;
      while (node_cursor < rest.size()) {
        const std::string node = next_token(rest, node_cursor);
        if (node.empty()) {
          break;
        }
        if (std::find(database.nodes.begin(), database.nodes.end(), node) == database.nodes.end()) {
          database.nodes.push_back(node);
        }
      }
      continue;
    }
  }

  if (pending.has_value()) {
    database.messages.push_back(*pending);
  }
  if (database.messages.empty()) {
    throw std::runtime_error("DBC contains no BO_ message definitions");
  }
  return database;
}

std::string format_number(double value) {
  if (!std::isfinite(value)) {
    throw std::runtime_error("PPS numbers must be finite");
  }
  if (std::floor(value) == value && std::abs(value) < 1e15) {
    return std::to_string(static_cast<long long>(value));
  }
  char buffer[64] = {0};
  std::snprintf(buffer, sizeof(buffer), "%.3f", value);
  return buffer;
}

std::string encode_pps_delta(const std::string& channel, const std::vector<PpsEntry>& entries) {
  std::string text = "@" + channel;
  for (const auto& entry : entries) {
    // Real PPS writes numbers as `key:n:value`, booleans as `key:b:value` and strings with an
    // EMPTY type (`key::value`); 's' is only this code's internal tag for a string entry.
    const std::string type = entry.kind == 's' ? std::string() : std::string(1, entry.kind);
    text += "\n" + entry.key + ":" + type + ":" + entry.value;
  }
  return text;
}

AnomalyWatchdog::AnomalyWatchdog(WatchdogConfig config) : config_(std::move(config)) {
  if (!(config_.expected_period_ms > 0) || !(config_.timeout_factor > 0) ||
      config_.max_counter_jump < 0 || !(config_.max_slew_per_ms > 0)) {
    throw std::runtime_error("invalid watchdog configuration");
  }
}

void AnomalyWatchdog::reset() { state_.clear(); }

std::vector<Anomaly> AnomalyWatchdog::observe(const WatchdogObservation& observation) {
  std::vector<Anomaly> anomalies;
  const auto found = state_.find(observation.message_id);
  const bool has_previous = found != state_.end();

  MessageState next;
  if (has_previous) {
    next = found->second;
    next.timeout_announced = false;
  }
  next.last_observed_ms = observation.timestamp_ms;
  if (observation.counter.has_value()) {
    next.last_counter = observation.counter;
  }
  for (const auto& entry : observation.values) {
    next.values[entry.first] = entry.second;
  }

  if (!observation.crc_valid) {
    anomalies.push_back(Anomaly{AnomalyCode::CrcMismatch, observation.message_id, "",
                                "SAE J1850 CRC-8 checksum does not match the payload"});
  }

  if (has_previous && observation.counter.has_value() && found->second.last_counter.has_value()) {
    const int delta = (observation.counter.value() - found->second.last_counter.value() + 16) % 16;
    const bool frozen = delta == 0;
    const int missed = frozen ? 0 : delta - 1;
    if (frozen || missed > config_.max_counter_jump) {
      anomalies.push_back(Anomaly{
          AnomalyCode::CounterJump, observation.message_id, "",
          frozen ? "rolling counter froze between messages"
                 : "rolling counter skipped " + std::to_string(missed) + " step(s)"});
    }
  }

  if (has_previous) {
    const std::int64_t elapsed_ms = observation.timestamp_ms - found->second.last_observed_ms;
    for (const auto& signal_name : config_.slew_signals) {
      const auto before = found->second.values.find(signal_name);
      const auto after = observation.values.find(signal_name);
      if (before == found->second.values.end() || after == observation.values.end()) {
        continue;
      }
      if (elapsed_ms <= 0) {
        continue;
      }
      const double delta = std::abs(after->second - before->second) / static_cast<double>(elapsed_ms);
      if (delta > config_.max_slew_per_ms) {
        anomalies.push_back(Anomaly{
            AnomalyCode::SlewExceeded, observation.message_id, signal_name,
            signal_name + " moved " + format_number(std::abs(after->second - before->second)) + " in " +
                std::to_string(elapsed_ms) + " ms (" + format_number(delta) + "/ms)"});
      }
    }
  }

  state_[observation.message_id] = next;
  return anomalies;
}

std::vector<Anomaly> AnomalyWatchdog::tick(std::int64_t now_ms) {
  std::vector<Anomaly> anomalies;
  const double limit = config_.expected_period_ms * config_.timeout_factor;
  for (auto& entry : state_) {
    if (entry.second.timeout_announced) {
      continue;
    }
    const std::int64_t silent_ms = now_ms - entry.second.last_observed_ms;
    if (static_cast<double>(silent_ms) > limit) {
      entry.second.timeout_announced = true;
      anomalies.push_back(Anomaly{AnomalyCode::EcuTimeout, entry.first, "",
                                  "ECU silent for " + std::to_string(silent_ms) + " ms (limit " +
                                      format_number(limit) + " ms)"});
    }
  }
  return anomalies;
}

}  // namespace drivepulse
