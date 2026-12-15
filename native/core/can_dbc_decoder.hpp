#pragma once

#include <cstddef>
#include <cstdint>
#include <map>
#include <optional>
#include <string>
#include <vector>

namespace drivepulse {

enum class ByteOrder { Intel, Motorola };

enum class AnomalyCode { CrcMismatch, CounterJump, EcuTimeout, SlewExceeded };

const char* to_string(AnomalyCode code);

struct SignalDef {
  std::string name;
  int start_bit = 0;
  int length = 0;
  ByteOrder byte_order = ByteOrder::Intel;
  bool is_signed = false;
  double scale = 1.0;
  double offset = 0.0;
  double minimum = 0.0;
  double maximum = 0.0;
  std::string unit;
};

struct MessageDef {
  std::uint32_t id = 0;
  std::string name;
  int dlc = 8;
  std::string sender;
  std::vector<SignalDef> signals;

  const SignalDef* signal(const std::string& signal_name) const;
};

struct DbcDatabase {
  std::vector<std::string> nodes;
  std::vector<MessageDef> messages;

  const MessageDef* message(std::uint32_t id) const;
};

struct CanFrame {
  std::uint32_t id = 0;
  std::vector<std::uint8_t> data;
  std::int64_t timestamp_ms = 0;
};

struct DecodedSignal {
  std::string name;
  double raw_value = 0.0;
  double value = 0.0;
  std::string unit;
};

struct Anomaly {
  AnomalyCode code = AnomalyCode::CrcMismatch;
  std::uint32_t message_id = 0;
  std::string signal;
  std::string detail;
};

/** The absolute bit indices a signal occupies in extraction order (Motorola: MSB first; Intel: increasing from start_bit). */
std::vector<int> signal_bit_positions(const SignalDef& signal);

/** Byte span a signal touches, so definitions can be rejected against the DLC. */
bool signal_fits(const SignalDef& signal, int dlc);

std::int64_t extract_raw_signed(const CanFrame& frame, const SignalDef& signal);

std::uint64_t extract_raw_unsigned(const CanFrame& frame, const SignalDef& signal);

DecodedSignal decode_signal(const CanFrame& frame, const SignalDef& signal);

std::vector<DecodedSignal> decode_signals(const MessageDef& message, const CanFrame& frame);

/** SAE J1850 CRC-8: poly 0x1D, init 0xFF, xorout 0xFF, check value 0x4B. */
std::uint8_t compute_crc8(const std::vector<std::uint8_t>& payload, std::size_t from,
                          std::size_t to);

bool is_frame_crc_valid(const CanFrame& frame, std::size_t crc_byte_index);

/** Parse the Vector DBC subset: BU_, BO_ and SG_ records. Throws std::runtime_error. */
DbcDatabase parse_dbc(const std::string& text);

/** QNX PPS delta wire form: `@channel` plus one `key:type:value` line per entry. */
struct PpsEntry {
  std::string key;
  char kind = 'n';
  std::string value;
};

std::string format_number(double value);

std::string encode_pps_delta(const std::string& channel, const std::vector<PpsEntry>& entries);

struct WatchdogConfig {
  double expected_period_ms = 20.0;
  double timeout_factor = 3.0;
  int max_counter_jump = 1;
  double max_slew_per_ms = 1000.0;
  std::vector<std::string> slew_signals;
};

struct WatchdogObservation {
  std::uint32_t message_id = 0;
  std::int64_t timestamp_ms = 0;
  bool crc_valid = true;
  std::optional<int> counter;
  std::map<std::string, double> values;
};

/** The automotive safety monitor mirroring `anomalyWatchdog.ts`. */
class AnomalyWatchdog {
 public:
  explicit AnomalyWatchdog(WatchdogConfig config = WatchdogConfig{});

  std::vector<Anomaly> observe(const WatchdogObservation& observation);

  std::vector<Anomaly> tick(std::int64_t now_ms);

  void reset();

 private:
  struct MessageState {
    std::int64_t last_observed_ms = 0;
    std::optional<int> last_counter;
    bool timeout_announced = false;
    std::map<std::string, double> values;
  };

  WatchdogConfig config_;
  std::map<std::uint32_t, MessageState> state_;
};

}  // namespace drivepulse
