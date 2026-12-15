"""DrivePulse on QNX: replay through the real daemon and diff against the expected output."""
import pathlib, sys, time
from vm import QnxVm

HERE = pathlib.Path(__file__).resolve().parent
mode = sys.argv[1] if len(sys.argv) > 1 else "shift=1,sleep=off"
name = sys.argv[2] if len(sys.argv) > 2 else "drivepulse_run"
vm = QnxVm(accel="tcg", smp="1" if mode != "none" else "2", kernel=HERE / "ifs_new.bin", icount=None if mode == "none" else mode, log=f"{name}.serial.log")
log = []

def step(cmd, timeout=60):
    out, rc = vm.run(cmd, timeout)
    log.append((cmd, out, rc))
    print(f"$ {cmd}\n{out}\n[rc={rc}]")
    return out, rc

t0 = time.time()
try:
    vm.start()
    vm.wait(r"Process count:\d+", 600, from_start=True)
    time.sleep(6)
    vm.pos = len(vm.text())
    vm.wait_shell(180)
    vm.run("stty -echo 2>/dev/null; PS1='QNX# '; export PS1; cd /tmp")
    step("uname -a")
    step("cp /proc/boot/qnx_pps_daemon /proc/boot/drivepulse.dbc /proc/boot/drivepulse-demo.txt /proc/boot/drivepulse-demo.expected.txt /tmp/ && chmod +x /tmp/qnx_pps_daemon && echo copied")
    step("cd /tmp && ./qnx_pps_daemon drivepulse.dbc --replay drivepulse-demo.txt --pps-path /tmp/telemetry.pps > replay.out 2> replay.err; echo exit=$?", 180)
    step("wc -l replay.out drivepulse-demo.expected.txt; tail -2 replay.out", 30)
    step("diff replay.out drivepulse-demo.expected.txt && echo REPLAY MATCHES EXPECTED || echo REPLAY DIFFERS", 30)
    step("head -10 /tmp/telemetry.pps", 30)
    step("slog2info 2>&1 | grep -i drivepulse | head -6; true", 30)
    step("./qnx_pps_daemon drivepulse.dbc --pps-path /tmp/live.pps; echo exit=$?", 30)
finally:
    (HERE / f"{name}.txt").write_text("\n".join(f"$ {c}\n{o}\n[rc={r}]" for c, o, r in log), encoding="utf-8")
    vm.stop()
print("done in", int(time.time() - t0), "s")
