#pragma once

// Replay line format, portable (no OS headers):
//
//   delay_ms id data_hex        e.g.   20 0x123 0011223344556677
//
// delay_ms is a decimal integer (0..3600000), id is hex with or without 0x
// (at most 29 bits), data_hex is 2 to 16 hex characters (1 to 8 bytes).
// Blank lines and lines starting with # are ignored.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace drivepulse {

constexpr std::int64_t kMaxReplayDelayMs = 3600000;
constexpr std::uint32_t kMaxReplayCanId = 0x1fffffffu;
constexpr std::size_t kMaxReplayDataBytes = 8;

struct ReplayFrame {
  std::int64_t delay_ms = 0;
  std::uint32_t id = 0;
  std::vector<std::uint8_t> bytes;
};

struct ReplayLine {
  enum class Kind { Frame, Skipped, Error };
  Kind kind = Kind::Skipped;
  ReplayFrame frame;
  std::string error;
};

/** Parse one line: a frame, a skipped blank/comment line, or a clear error string. */
ReplayLine parse_replay_line(const std::string& line);

struct ReplayParseResult {
  std::vector<ReplayFrame> frames;
  std::string error;  // empty on success, otherwise "line N: <reason>"

  bool ok() const { return error.empty(); }
};

/** Parse a whole replay file; stops at the first bad line. */
ReplayParseResult parse_replay_text(const std::string& text);

}  // namespace drivepulse
