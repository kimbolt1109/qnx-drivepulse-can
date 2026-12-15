#include <cstdint>
#include <iostream>
#include <string>
#include <vector>

#include "replay_parser.hpp"

namespace {

using drivepulse::ReplayLine;

int failures = 0;

void check(bool condition, const std::string& what) {
  if (!condition) {
    std::cerr << "FAILED: " << what << "\n";
    ++failures;
  }
}

bool contains(const std::string& text, const std::string& part) {
  return text.find(part) != std::string::npos;
}

void expect_frame(const std::string& line, std::int64_t delay_ms, std::uint32_t id,
                  const std::vector<std::uint8_t>& bytes) {
  const ReplayLine parsed = drivepulse::parse_replay_line(line);
  check(parsed.kind == ReplayLine::Kind::Frame, "\"" + line + "\" parses as a frame: " + parsed.error);
  if (parsed.kind != ReplayLine::Kind::Frame) {
    return;
  }
  check(parsed.frame.delay_ms == delay_ms, "\"" + line + "\" delay_ms");
  check(parsed.frame.id == id, "\"" + line + "\" id");
  check(parsed.frame.bytes == bytes, "\"" + line + "\" bytes");
}

void expect_skipped(const std::string& line) {
  const ReplayLine parsed = drivepulse::parse_replay_line(line);
  check(parsed.kind == ReplayLine::Kind::Skipped, "\"" + line + "\" is ignored");
}

void expect_error(const std::string& line, const std::string& message_part) {
  const ReplayLine parsed = drivepulse::parse_replay_line(line);
  check(parsed.kind == ReplayLine::Kind::Error, "\"" + line + "\" is rejected");
  check(contains(parsed.error, message_part),
        "\"" + line + "\" error mentions \"" + message_part + "\", got \"" + parsed.error + "\"");
}

void test_valid_lines() {
  expect_frame("20 0x123 0011223344556677", 20, 0x123,
               {0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77});
  expect_frame("0 100 ff", 0, 0x100, {0xff});
  expect_frame("1000 0X1FFFFFFF AABBccdd", 1000, 0x1fffffffu, {0xaa, 0xbb, 0xcc, 0xdd});
  expect_frame("  5\t0x7e0   0102  ", 5, 0x7e0, {0x01, 0x02});
  expect_frame("20 0x100 15224a26f6566900\r", 20, 0x100, {0x15, 0x22, 0x4a, 0x26, 0xf6, 0x56, 0x69, 0x00});
  expect_frame("3600000 1 00", 3600000, 1, {0x00});
}

void test_comments_and_blank_lines() {
  expect_skipped("");
  expect_skipped("   \t ");
  expect_skipped("# a comment");
  expect_skipped("   # an indented comment");
  expect_skipped("#20 0x123 0011");
}

void test_bad_lines() {
  expect_error("20 0x123 00zz", "bad hex character 'z' in data");
  expect_error("20 0x12g 0011", "bad hex character 'g' in id");
  expect_error("20 0x123 123", "odd number of hex characters");
  expect_error("20 0x123 0011223344556677AA", "too long");
  expect_error("20 0x123 00112233445566778899", "too long");
  expect_error("20 0x123", "expected 3 fields");
  expect_error("20 0x123 0011 extra", "expected 3 fields");
  expect_error("abc 0x123 0011", "bad delay_ms");
  expect_error("-5 0x123 0011", "bad delay_ms");
  expect_error("3600001 0x123 0011", "out of range");
  expect_error("20 0x 0011", "no hex digits");
  expect_error("20 0x20000000 0011", "out of range");
  expect_error("20 123456789 0011", "out of range");
}

void test_whole_text() {
  const std::string text =
      "# demo\n"
      "\n"
      "0 0x100 1122334455667788\n"
      "20 0x100 8877665544332211\r\n"
      "# trailing comment";
  const drivepulse::ReplayParseResult parsed = drivepulse::parse_replay_text(text);
  check(parsed.ok(), "a valid file parses: " + parsed.error);
  check(parsed.frames.size() == 2, "two frames in the sample file");
  if (parsed.frames.size() == 2) {
    check(parsed.frames[0].delay_ms == 0 && parsed.frames[1].delay_ms == 20, "frame delays in order");
    check(parsed.frames[1].bytes.front() == 0x88, "second frame bytes");
  }

  const drivepulse::ReplayParseResult broken =
      drivepulse::parse_replay_text("0 0x100 1122\n# ok\n20 0x100 112\n");
  check(!broken.ok(), "a file with an odd length line is rejected");
  check(broken.error.rfind("line 3: ", 0) == 0, "the error names the 1-based line: " + broken.error);
  check(broken.frames.empty(), "no frames are returned from a rejected file");

  const drivepulse::ReplayParseResult empty = drivepulse::parse_replay_text("");
  check(empty.ok() && empty.frames.empty(), "an empty file is valid and has no frames");
}

}  // namespace

int main() {
  test_valid_lines();
  test_comments_and_blank_lines();
  test_bad_lines();
  test_whole_text();
  if (failures != 0) {
    std::cerr << failures << " assertion(s) failed\n";
    return 1;
  }
  std::cout << "replay_parser: all checks passed\n";
  return 0;
}
