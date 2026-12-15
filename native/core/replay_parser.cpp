#include "replay_parser.hpp"

#include <cstddef>

namespace drivepulse {
namespace {

bool is_blank(char character) {
  return character == ' ' || character == '\t' || character == '\r' || character == '\n';
}

std::vector<std::string> split_fields(const std::string& line) {
  std::vector<std::string> fields;
  std::size_t cursor = 0;
  while (cursor < line.size()) {
    while (cursor < line.size() && is_blank(line[cursor])) {
      ++cursor;
    }
    const std::size_t start = cursor;
    while (cursor < line.size() && !is_blank(line[cursor])) {
      ++cursor;
    }
    if (cursor > start) {
      fields.push_back(line.substr(start, cursor - start));
    }
  }
  return fields;
}

int hex_digit(char character) {
  if (character >= '0' && character <= '9') {
    return character - '0';
  }
  if (character >= 'a' && character <= 'f') {
    return character - 'a' + 10;
  }
  if (character >= 'A' && character <= 'F') {
    return character - 'A' + 10;
  }
  return -1;
}

ReplayLine failure(const std::string& message) {
  ReplayLine result;
  result.kind = ReplayLine::Kind::Error;
  result.error = message;
  return result;
}

bool parse_delay(const std::string& token, std::int64_t& delay_ms, std::string& error) {
  std::int64_t value = 0;
  for (const char character : token) {
    if (character < '0' || character > '9') {
      error = "bad delay_ms \"" + token + "\" (expected a non-negative decimal integer)";
      return false;
    }
    value = value * 10 + (character - '0');
    if (value > kMaxReplayDelayMs) {
      error = "delay_ms \"" + token + "\" is out of range (maximum " +
              std::to_string(kMaxReplayDelayMs) + ")";
      return false;
    }
  }
  delay_ms = value;
  return true;
}

bool parse_id(const std::string& token, std::uint32_t& id, std::string& error) {
  std::string digits = token;
  if (digits.size() >= 2 && digits[0] == '0' && (digits[1] == 'x' || digits[1] == 'X')) {
    digits = digits.substr(2);
  }
  if (digits.empty()) {
    error = "bad id \"" + token + "\" (no hex digits)";
    return false;
  }
  if (digits.size() > 8) {
    error = "id \"" + token + "\" is out of range (more than 8 hex digits)";
    return false;
  }
  std::uint32_t value = 0;
  for (const char character : digits) {
    const int digit = hex_digit(character);
    if (digit < 0) {
      error = std::string("bad hex character '") + character + "' in id \"" + token + "\"";
      return false;
    }
    value = (value << 4) | static_cast<std::uint32_t>(digit);
  }
  if (value > kMaxReplayCanId) {
    error = "id \"" + token + "\" is out of range (maximum 0x1fffffff)";
    return false;
  }
  id = value;
  return true;
}

bool parse_data(const std::string& token, std::vector<std::uint8_t>& bytes, std::string& error) {
  for (const char character : token) {
    if (hex_digit(character) < 0) {
      error = std::string("bad hex character '") + character + "' in data \"" + token + "\"";
      return false;
    }
  }
  if (token.size() > kMaxReplayDataBytes * 2) {
    error = "data is too long (" + std::to_string(token.size()) +
            " hex characters, maximum 16 for 8 bytes)";
    return false;
  }
  if (token.size() % 2 != 0) {
    error = "data has an odd number of hex characters (" + std::to_string(token.size()) + ")";
    return false;
  }
  bytes.clear();
  for (std::size_t index = 0; index < token.size(); index += 2) {
    bytes.push_back(static_cast<std::uint8_t>((hex_digit(token[index]) << 4) |
                                              hex_digit(token[index + 1])));
  }
  return true;
}

}  // namespace

ReplayLine parse_replay_line(const std::string& line) {
  const std::vector<std::string> fields = split_fields(line);
  if (fields.empty() || fields[0][0] == '#') {
    return ReplayLine{};
  }
  if (fields.size() != 3) {
    return failure("expected 3 fields (delay_ms id data_hex), got " + std::to_string(fields.size()));
  }
  ReplayLine result;
  std::string error;
  if (!parse_delay(fields[0], result.frame.delay_ms, error) ||
      !parse_id(fields[1], result.frame.id, error) ||
      !parse_data(fields[2], result.frame.bytes, error)) {
    return failure(error);
  }
  result.kind = ReplayLine::Kind::Frame;
  return result;
}

ReplayParseResult parse_replay_text(const std::string& text) {
  ReplayParseResult result;
  std::size_t line_number = 0;
  std::size_t cursor = 0;
  while (cursor <= text.size()) {
    const std::size_t newline = text.find('\n', cursor);
    const std::string line =
        newline == std::string::npos ? text.substr(cursor) : text.substr(cursor, newline - cursor);
    cursor = newline == std::string::npos ? text.size() + 1 : newline + 1;
    ++line_number;
    const ReplayLine parsed = parse_replay_line(line);
    if (parsed.kind == ReplayLine::Kind::Error) {
      result.frames.clear();
      result.error = "line " + std::to_string(line_number) + ": " + parsed.error;
      return result;
    }
    if (parsed.kind == ReplayLine::Kind::Frame) {
      result.frames.push_back(parsed.frame);
    }
  }
  return result;
}

}  // namespace drivepulse
