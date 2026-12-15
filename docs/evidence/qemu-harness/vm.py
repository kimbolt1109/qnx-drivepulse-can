"""Tiny QEMU driver for the QNX 8.0 quickstart image: boot, serial shell, upload, run.

The serial console (devc-ser8250 + ksh on /dev/ser1) gives a shell with no login, so the
whole session is scripted over a loopback TCP socket. Nothing here touches the original
image: the disk is a qcow2 overlay of it.
"""
import base64
import gzip
import hashlib
import pathlib
import re
import socket
import subprocess
import threading
import time

QEMU = r"C:\qemu\qemu-system-x86_64.exe"
HERE = pathlib.Path(__file__).resolve().parent


class QnxVm:
    def __init__(self, accel="tcg", ram="1536", port=5601, smp="2", log="serial.log", kernel=None, icount=None):
        self.accel, self.ram, self.port, self.smp, self.kernel, self.icount = accel, ram, port, smp, kernel, icount
        self.logpath = HERE / log
        self.buf = bytearray()
        self.pos = 0
        self.lock = threading.Lock()
        self.proc = None
        self.sock = None
        self.n = 0

    def start(self):
        accel = "whpx,kernel-irqchip=off" if self.accel == "whpx" else "tcg,thread=multi"
        cpu = "qemu64,+popcnt,+ssse3,+sse4.1,+sse4.2" if self.accel == "whpx" else "max"
        cmd = [
            QEMU, "-machine", "pc", "-accel", accel, "-cpu", cpu, "-smp", self.smp, "-m", self.ram,
            "-drive", f"file={HERE / 'overlay.qcow2'},if=ide,format=qcow2",
            "-netdev", "user,id=n0", "-device", "virtio-net-pci,netdev=n0",
            "-serial", f"tcp:127.0.0.1:{self.port},server=on,wait=off",
            "-display", "none", "-monitor", "none", "-no-reboot",
        ]
        if self.kernel:
            cmd += ["-kernel", str(self.kernel)]
        if self.icount:
            cmd += ["-icount", self.icount]
            cmd = [c.replace("tcg,thread=multi", "tcg") for c in cmd]
        self.proc = subprocess.Popen(cmd, stdout=open(HERE / "qemu.out", "wb"),
                                     stderr=open(HERE / "qemu.err", "wb"))
        for _ in range(100):
            try:
                self.sock = socket.create_connection(("127.0.0.1", self.port), timeout=2)
                break
            except OSError:
                time.sleep(0.2)
                if self.proc.poll() is not None:
                    raise RuntimeError("qemu exited: " + (HERE / "qemu.err").read_text(errors="replace"))
        else:
            raise RuntimeError("could not connect to the serial port")
        self.sock.settimeout(None)
        self.logf = open(self.logpath, "wb")
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while True:
            try:
                data = self.sock.recv(4096)
            except OSError:
                return
            if not data:
                return
            with self.lock:
                self.buf += data
            self.logf.write(data)
            self.logf.flush()

    def text(self):
        with self.lock:
            return self.buf.decode("utf-8", errors="replace")

    def wait(self, pattern, timeout=120, from_start=False):
        rx = re.compile(pattern)
        end = time.time() + timeout
        while time.time() < end:
            t = self.text()
            m = rx.search(t if from_start else t[self.pos:])
            if m:
                if not from_start:
                    self.pos += m.end()
                return m
            if self.proc.poll() is not None:
                raise RuntimeError("qemu exited early")
            time.sleep(0.2)
        raise TimeoutError(f"timeout waiting for {pattern!r}; tail:\n{self.text()[-1500:]}")

    def wait_shell(self, timeout=300):
        """Poke the serial console until a shell answers."""
        end = time.time() + timeout
        n = 0
        while time.time() < end:
            n += 1
            mark = f"__SH{n}__"
            self.send(f"echo {mark}$((1+1)){mark}\n")
            try:
                self.wait(rf"{mark}2{mark}", 6)
                return True
            except TimeoutError:
                continue
        raise TimeoutError("no shell on the serial console; tail:\n" + self.text()[-1500:])

    def send(self, s):
        self.sock.sendall(s.encode())

    def run(self, cmd, timeout=60):
        """Run one shell command; return (output, exit_code)."""
        self.n += 1
        tag = f"__RC{self.n}__"
        start = len(self.text())
        self.send(f"{cmd}; echo {tag}$?{tag}\n")
        m = self.wait(rf"{tag}(\d+){tag}", timeout)
        out = self.text()[start:]
        out = out[: out.rfind(tag + m.group(1) + tag)]
        lines = out.replace("\r", "").split("\n")
        if lines and tag in lines[0]:
            lines = lines[1:]
        return "\n".join(lines).strip("\n"), int(m.group(1))

    def upload(self, local, remote, gz=True):
        data = pathlib.Path(local).read_bytes()
        md5 = hashlib.md5(data).hexdigest()
        raw = gzip.compress(data, 9) if gz else data
        b64 = base64.b64encode(raw).decode()
        self.run(f"rm -f {remote}.b64 {remote}.gz")
        chunk = 96
        for i in range(0, len(b64), chunk):
            self.send(f"echo '{b64[i:i + chunk]}' >> {remote}.b64\n")
            if (i // chunk) % 40 == 39:
                self.run("true", 60)
        self.run("true", 120)
        if gz:
            self.run(f"base64 -d {remote}.b64 > {remote}.gz && gunzip -c {remote}.gz > {remote}", 120)
        else:
            self.run(f"base64 -d {remote}.b64 > {remote}", 120)
        out, rc = self.run(f"chmod +x {remote}; md5sum {remote}", 60)
        got = out.split()[0] if out.split() else ""
        if got != md5:
            raise RuntimeError(f"md5 mismatch for {remote}: guest {got!r} host {md5!r} ({out!r})")
        self.run(f"rm -f {remote}.b64 {remote}.gz")
        return md5

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
