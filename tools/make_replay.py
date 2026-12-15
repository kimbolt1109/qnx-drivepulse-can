#!/usr/bin/env python3
"""Generate the deterministic DrivePulse demo replay (standard library only).

Writes, relative to the project root:
  native/replay/drivepulse.dbc        the DBC embedded in tests/fixtures/can_vectors.json, byte for byte
  native/replay/drivepulse-demo.txt   60 DRIVE_STATUS (0x100) frames, one `delay_ms id data_hex` line each

The frames follow the project's own DBC and golden fixture values: the first frame
is the fixture frame (87.25 km/h, 2450.5 rpm, gear 3, 71 degC, counter 5). The
sequence is normal driving with exactly four planted faults:

  frame 21  Crc8 byte corrupted                       -> CRC_MISMATCH
  frame 31  rolling counter skips 3 steps             -> COUNTER_JUMP
  frame 41  arrives 200 ms after frame 40 (> 60 ms)   -> ECU_TIMEOUT (raised by tick() in the silence)
  frame 51  VehicleSpeed steps +150 km/h in 20 ms     -> SLEW_EXCEEDED (limit 2.5 km/h per ms)

Run from anywhere:  python tools/make_replay.py
Then regenerate the expected output with the host CLI (see README, Replay mode).
"""

import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURE = os.path.join(ROOT, "tests", "fixtures", "can_vectors.json")
OUT_DIR = os.path.join(ROOT, "native", "replay")

DRIVE_STATUS_ID = 0x100
FRAME_COUNT = 60
CADENCE_MS = 20
CRC_FRAME = 21
COUNTER_JUMP_FRAME = 31
GAP_FRAME = 41
GAP_MS = 200
SLEW_FRAME = 51
SLEW_STEP_CENTI_KMH = 15000
COUNTER_JUMP_STEPS = 3


def crc8_j1850(payload):
    """SAE J1850 CRC-8: poly 0x1D, init 0xFF, xorout 0xFF, MSB first (check value 0x4B)."""
    crc = 0xFF
    for byte in payload:
        crc ^= byte
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1D) & 0xFF if crc & 0x80 else (crc << 1) & 0xFF
    return crc ^ 0xFF


def pack_drive_status(speed_centi_kmh, rpm_quarters, gear, coolant_c, counter, crc_xor=0):
    """DRIVE_STATUS bytes. Raw values come from the DBC: speed 0|16 x0.01, rpm 16|16 x0.25,
    gear 32|4 offset -3, coolant 36|8 signed offset -40, counter 44|4, Crc8 48|8 over bytes 0-5."""
    coolant_raw = coolant_c + 40
    if not -128 <= coolant_raw <= 127:
        raise ValueError("coolant %d degC does not fit the signed 8 bit raw range" % coolant_c)
    word = (
        speed_centi_kmh
        | (rpm_quarters << 16)
        | ((gear + 3) << 32)
        | ((coolant_raw & 0xFF) << 36)
        | ((counter & 0xF) << 44)
    )
    data = list(word.to_bytes(6, "little"))
    data.append(crc8_j1850(data) ^ crc_xor)
    data.append(0)
    return data


def unpack_drive_status(data):
    """Independent little-endian decode used to prove the packer round-trips."""
    word = int.from_bytes(bytes(data[:6]), "little")
    coolant_raw = (word >> 36) & 0xFF
    if coolant_raw > 127:
        coolant_raw -= 256
    return {
        "speed_centi_kmh": word & 0xFFFF,
        "rpm_quarters": (word >> 16) & 0xFFFF,
        "gear": ((word >> 32) & 0xF) - 3,
        "coolant_c": coolant_raw - 40,
        "counter": (word >> 44) & 0xF,
        "crc": data[6],
    }


def self_check_against_fixture(fixture):
    assert crc8_j1850(b"123456789") == 0x4B, "CRC-8 check value"
    for case in fixture["cases"]:
        frame = case["frame"]
        if frame["id"] != DRIVE_STATUS_ID:
            continue
        data = frame["data"]
        crc_ok = crc8_j1850(data[:6]) == data[6]
        assert crc_ok == case["expect"]["crcValid"], "fixture CRC agrees: " + case["name"]
        decoded = unpack_drive_status(data)
        expected = case["expect"]["signals"]
        assert decoded["speed_centi_kmh"] == round(expected["VehicleSpeed"] * 100), case["name"]
        assert decoded["rpm_quarters"] == round(expected["EngineRpm"] * 4), case["name"]
        assert decoded["gear"] == expected["Gear"], case["name"]
        assert decoded["coolant_c"] == expected["CoolantTemp"], case["name"]
        assert decoded["counter"] == expected["RollingCounter"], case["name"]
        repacked = pack_drive_status(
            decoded["speed_centi_kmh"],
            decoded["rpm_quarters"],
            decoded["gear"],
            decoded["coolant_c"],
            decoded["counter"],
            crc_xor=decoded["crc"] ^ crc8_j1850(data[:6]),
        )
        assert repacked == data, "pack() reproduces fixture frame: " + case["name"]


def build_frames():
    """One dict per frame: delay, bytes and the planted fault (or None)."""
    frames = []
    counter = 5
    for index in range(FRAME_COUNT):
        number = index + 1
        counter = counter + 1 if index else counter
        fault = None
        if number == COUNTER_JUMP_FRAME:
            counter += COUNTER_JUMP_STEPS
            fault = "COUNTER_JUMP"
        speed = 8725 + 25 * index
        if number >= SLEW_FRAME:
            speed += SLEW_STEP_CENTI_KMH
        shifted = number >= 26
        rpm_quarters = 9802 + 8 * index - (2400 if shifted else 0)
        gear = 4 if shifted else 3
        coolant = 71 + index // 12
        crc_xor = 0
        if number == CRC_FRAME:
            crc_xor = 0xA5
            fault = "CRC_MISMATCH"
        delay = 0 if index == 0 else CADENCE_MS
        if number == GAP_FRAME:
            delay = GAP_MS
            fault = "ECU_TIMEOUT"
        if number == SLEW_FRAME:
            fault = "SLEW_EXCEEDED"
        frames.append(
            {
                "number": number,
                "delay": delay,
                "data": pack_drive_status(speed, rpm_quarters, gear, coolant, counter, crc_xor),
                "fault": fault,
            }
        )
    return frames


FAULT_NOTES = {
    "CRC_MISMATCH": "Crc8 byte corrupted -> CRC_MISMATCH",
    "COUNTER_JUMP": "rolling counter skips %d steps -> COUNTER_JUMP" % COUNTER_JUMP_STEPS,
    "ECU_TIMEOUT": "%d ms of silence before this frame -> ECU_TIMEOUT (from tick(), printed before the frame)" % GAP_MS,
    "SLEW_EXCEEDED": "VehicleSpeed steps +%d km/h in %d ms -> SLEW_EXCEEDED" % (SLEW_STEP_CENTI_KMH // 100, CADENCE_MS),
}


def render_replay(frames):
    lines = [
        "# DrivePulse demo replay: one line per frame: delay_ms id data_hex",
        "# Generated by tools/make_replay.py from the project DBC and golden fixture; do not edit by hand.",
        "# DBC: native/replay/drivepulse.dbc, DRIVE_STATUS 0x100, %d frames at %d ms cadence." % (FRAME_COUNT, CADENCE_MS),
        "# Frame 1 is the fixture frame (87.25 km/h, 2450.5 rpm, gear 3, 71 degC, counter 5).",
        "# Planted faults: CRC_MISMATCH, COUNTER_JUMP, ECU_TIMEOUT, SLEW_EXCEEDED, once each.",
    ]
    for frame in frames:
        if frame["fault"] is not None:
            lines.append("# frame %d: %s" % (frame["number"], FAULT_NOTES[frame["fault"]]))
        lines.append("%d 0x%x %s" % (frame["delay"], DRIVE_STATUS_ID, "".join("%02x" % byte for byte in frame["data"])))
    return "\n".join(lines) + "\n"


def main():
    with open(FIXTURE, "r", encoding="utf-8") as handle:
        fixture = json.load(handle)
    self_check_against_fixture(fixture)

    frames = build_frames()
    assert len(frames) == FRAME_COUNT
    for frame in frames:
        decoded = unpack_drive_status(frame["data"])
        assert (decoded["crc"] == crc8_j1850(frame["data"][:6])) == (frame["fault"] != "CRC_MISMATCH")

    os.makedirs(OUT_DIR, exist_ok=True)
    with open(os.path.join(OUT_DIR, "drivepulse.dbc"), "wb") as handle:
        handle.write(fixture["dbc"].encode("utf-8"))
    with open(os.path.join(OUT_DIR, "drivepulse-demo.txt"), "wb") as handle:
        handle.write(render_replay(frames).encode("ascii"))
    print("wrote %s and %s (%d frames, 4 planted faults)" % (
        os.path.join("native", "replay", "drivepulse.dbc"),
        os.path.join("native", "replay", "drivepulse-demo.txt"),
        len(frames),
    ))
    return 0


if __name__ == "__main__":
    sys.exit(main())
