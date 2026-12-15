#!/usr/bin/env python3
"""Independent check of Motorola (@0) start-bit numbering (review gap 1).

The reference decoder here does NOT use the "sawtooth walk" that the project
code uses. It uses the Vector convention directly: the DBC start bit of a
Motorola signal is the signal's MSB, and the signal then occupies `length`
consecutive bits of the payload read as one big-endian bit string.

  1. A table of hand-derived Vector examples (7|16@0 is bytes 0-1 big-endian).
  2. The reference against the C++ core (host_can_cli) on many start/length
     combinations and frames, in one DBC with one message and many signals.
  3. The same combinations against the TypeScript package build (node).

Standard library only. Run from the project root:
  python tools/check_motorola.py [--cli native/build/Release/host_can_cli.exe]
"""

import argparse
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAILURES = []


def check(condition, what):
    if not condition:
        FAILURES.append(what)
        print("FAIL: " + what)


def ref_first_bit(start):
    """Index of the signal MSB inside the big-endian bit string of the payload."""
    return (start // 8) * 8 + (7 - start % 8)


def ref_fits(start, length, dlc=8):
    return ref_first_bit(start) + length <= dlc * 8


def ref_motorola(data, start, length, signed):
    bits = "".join(format(byte, "08b") for byte in data)
    first = ref_first_bit(start)
    field = bits[first : first + length]
    if len(field) != length:
        raise ValueError("signal overruns the payload")
    raw = int(field, 2)
    if signed and raw >> (length - 1):
        raw -= 1 << length
    return raw


def hand_derived_examples():
    frame = [0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC, 0xDE, 0xF0]
    # (start, length, signed, data, expected raw) worked out by hand from the
    # Vector rule "start bit = MSB, bits run down to bit 0, then to bit 7 of the next byte".
    examples = [
        (7, 16, False, frame, 0x1234),  # the canonical Vector example: bytes 0-1
        (23, 8, False, frame, 0x56),  # byte 2
        (15, 8, False, frame, 0x34),  # byte 1
        (3, 12, False, frame, 0x234),  # bits 3..0 of byte 0, then byte 1
        (7, 16, True, [0xFF, 0x38], -200),  # 0xFF38 as signed 16 bit
        (7, 12, True, [0xE7, 0x01], -400),  # fixture BrakePressure raw (scale 0.5 -> -200)
        (31, 1, False, [0xE7, 0x01, 0xFC, 0xCD], 1),  # bit 7 of byte 3 (0xCD)
    ]
    for start, length, signed, data, expected in examples:
        got = ref_motorola(data, start, length, signed)
        check(got == expected, "hand example %d|%d@0%s -> %d (reference gave %d)" % (start, length, "-" if signed else "+", expected, got))
    check(not ref_fits(56, 8), "56|8@0+ does not fit an 8 byte message")
    check(ref_fits(63, 8), "63|8@0+ is byte 7 and fits")
    print("hand-derived Vector examples: %d checked" % len(examples))
    return examples


def build_dbc(specs):
    lines = ["BU_: ENGINE", "", "BO_ 1 MOTO: 8 ENGINE"]
    for name, start, length, signed in specs:
        lines.append(' SG_ %s : %d|%d@0%s (1,0) [0|0] "" ENGINE' % (name, start, length, "-" if signed else "+"))
    return "\n".join(lines) + "\n"


def make_specs():
    specs = []
    for start in range(64):
        for length in (1, 2, 3, 5, 8, 11, 12, 16, 17, 24, 32):
            if ref_fits(start, length):
                for signed in (False, True):
                    specs.append(("S%d_%d_%s" % (start, length, "s" if signed else "u"), start, length, signed))
    return specs


def make_frames():
    rng = random.Random(20261215)
    frames = [
        [0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC, 0xDE, 0xF0],
        [0xE7, 0x01, 0xFC, 0xCD, 0x00, 0xFB, 0x2E, 0x2A],
        [0xFF] * 8,
        [0x00] * 8,
    ]
    for _ in range(6):
        frames.append([rng.randrange(256) for _ in range(8)])
    return frames


def run_cli(cli, dbc_path, frame):
    args = [cli, "--dbc", dbc_path, "--id", "1"] + ["%02x" % byte for byte in frame]
    out = subprocess.run(args, capture_output=True, text=True, check=False)
    if out.returncode != 0:
        raise RuntimeError("host_can_cli failed: " + out.stderr.strip())
    return {item["name"]: item["value"] for item in json.loads(out.stdout.splitlines()[0])["signals"]}


NODE_SCRIPT = """
const path = require('path');
const core = require(path.join(process.argv[1], 'packages/can-core/dist/index.js'));
let input = '';
process.stdin.on('data', (chunk) => (input += chunk));
process.stdin.on('end', () => {
  const { dbc, frames } = JSON.parse(input);
  const database = core.parseDbc(dbc);
  const message = core.findMessage(database, 1);
  const result = frames.map((data) => {
    const values = {};
    for (const decoded of core.decodeSignals(message, { id: 1, data, timestampMs: 0 })) {
      values[decoded.name] = decoded.value;
    }
    return values;
  });
  process.stdout.write(JSON.stringify(result));
});
"""


def run_node(dbc_text, frames):
    out = subprocess.run(
        ["node", "-e", NODE_SCRIPT, ROOT],
        input=json.dumps({"dbc": dbc_text, "frames": frames}),
        capture_output=True,
        text=True,
        check=False,
    )
    if out.returncode != 0:
        raise RuntimeError("node failed: " + out.stderr.strip())
    return json.loads(out.stdout)


def compare(label, specs, frames, results):
    mismatches = 0
    total = 0
    for frame, values in zip(frames, results):
        for name, start, length, signed in specs:
            total += 1
            expected = ref_motorola(frame, start, length, signed)
            got = values.get(name)
            if got is None or abs(got - expected) > 1e-9:
                mismatches += 1
                if mismatches <= 5:
                    print("  %s mismatch %s on %s: reference %d, got %s" % (label, name, bytes(frame).hex(), expected, got))
    check(mismatches == 0, "%s: %d mismatches in %d signal decodes" % (label, mismatches, total))
    print("%s: %d signal decodes compared, %d mismatches" % (label, total, mismatches))


def main():
    parser = argparse.ArgumentParser()
    default_cli = os.path.join(ROOT, "native", "build", "Release", "host_can_cli.exe")
    if not os.path.exists(default_cli):
        default_cli = os.path.join(ROOT, "native", "build", "host_can_cli")
    parser.add_argument("--cli", default=default_cli)
    arguments = parser.parse_args()

    hand_derived_examples()
    specs = make_specs()
    frames = make_frames()
    dbc_text = build_dbc(specs)
    print("generated %d Motorola signals, %d frames" % (len(specs), len(frames)))

    if os.path.exists(arguments.cli):
        with tempfile.TemporaryDirectory() as folder:
            dbc_path = os.path.join(folder, "motorola.dbc")
            with open(dbc_path, "w", newline="\n") as handle:
                handle.write(dbc_text)
            results = [run_cli(arguments.cli, dbc_path, frame) for frame in frames]
            compare("C++ host_can_cli", specs, frames, results)
            overrun_path = os.path.join(folder, "overrun.dbc")
            with open(overrun_path, "w", newline="\n") as handle:
                handle.write(build_dbc([("Late", 56, 8, False)]))
            rejected = subprocess.run(
                [arguments.cli, "--dbc", overrun_path, "--id", "1", "00", "00", "00", "00", "00", "00", "00", "00"],
                capture_output=True,
                text=True,
                check=False,
            )
            check(rejected.returncode != 0, "C++ rejects 56|8@0+ in an 8 byte message")
    else:
        print("SKIPPED C++ comparison: %s not found" % arguments.cli)

    dist = os.path.join(ROOT, "packages", "can-core", "dist", "index.js")
    if shutil.which("node") and os.path.exists(dist):
        compare("TypeScript can-core", specs, frames, run_node(dbc_text, frames))
    else:
        print("SKIPPED TypeScript comparison: node or packages/can-core/dist missing")

    if FAILURES:
        print("MOTOROLA CHECK FAILED (%d)" % len(FAILURES))
        return 1
    print("MOTOROLA CHECK OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
