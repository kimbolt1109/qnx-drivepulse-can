"""Rebuild a private copy of the QNX quickstart boot image (IFS) whose serial console runs a
plain shell instead of `login`. The original image and disk are not modified.

Usage: python build_ifs.py [extra_file ...]   (extra files are added under /proc/boot/)
"""
import os
import pathlib
import re
import shutil
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
SDK = pathlib.Path.home() / "qnx800"                                   # QNX SDP 8.0 install folder
IMG = SDK / "images" / "qemu" / "qemu"                                 # holds local/ and output/
EXTRACT = HERE / "ifs_x"                                              # dumpifs -x of the original
STAGE = HERE / "stage"
orig = (IMG / "output/build/ifs.build").read_text()

STAGE.mkdir(exist_ok=True)
flat = {p.name: p for p in list((EXTRACT / "proc/boot").glob("*")) + list((EXTRACT / "sbin").glob("*")) if p.is_file()}

# 1. modified slm.cfg: the serial console starts ksh directly (no password prompt)
slm = (EXTRACT / "proc/boot/slm.cfg").read_text()
new = slm.replace("/system/libexec/qnx/tty-login.sh", "/proc/boot/ksh")
assert new != slm, "console command not found in slm.cfg"
(HERE / "slm.cfg").write_text(new)

# 2. mirror every source path of the build file into STAGE using the extracted originals
lines = orig.splitlines()
out = []
depth = 0
need = []
for ln in lines:
    s = ln.strip()
    opens, closes = ln.count("{"), ln.count("}")
    in_block = depth > 0
    depth += opens - closes
    if in_block or opens or not s or s.startswith("#") or s.startswith("[search"):
        out.append(ln)
        continue
    body = re.sub(r"^(\[[^\]]*\]\s*)+", "", s)
    if "[type=link]" in s or not body:
        out.append(ln)
        continue
    src = body.split("=", 1)[1].strip() if "=" in body else body
    if src.startswith(("output/", "local/")):
        out.append(ln)
        continue
    base = os.path.basename(src)
    alias = next((k for k in flat if k.startswith(base + ".")), None)
    pick = flat.get(base) or (flat[alias] if alias else None)
    if pick is not None:
        dest = STAGE / src
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(pick, dest)
    else:
        need.append(src)
    out.append(ln)

# 3. use the modified slm.cfg and the staged tree; add extra files
txt = "\n".join(out) + "\n"
txt = re.sub(r"^\[search=.*?\]", f"[search={STAGE.as_posix()};{(SDK / 'target/qnx/x86_64/boot/sys').as_posix()};"
             f"{(SDK / 'target/qnx/x86_64').as_posix()};{(SDK / 'target/qnx').as_posix()};.]", txt, count=1, flags=re.S | re.M)
txt = txt.replace("slm.cfg=output/build/slm.cfg", f"slm.cfg={(HERE / 'slm.cfg').as_posix()}")
extra = []
for e in sys.argv[1:]:
    src_file = pathlib.Path(e).resolve()
    (HERE / "extra").mkdir(exist_ok=True)
    p = HERE / "extra" / src_file.name
    shutil.copyfile(src_file, p)
    perm = "0755" if p.suffix == "" else "0644"
    extra.append(f"[perms={perm}] {p.name}={p.as_posix()}")
txt = txt.replace("[perms=0444] slm.cfg=", "\n".join(extra) + ("\n" if extra else "") + "[perms=0444] slm.cfg=", 1)
(HERE / "ifs_new.build").write_text(txt)
print("not found in extracted set (will come from the SDK):", need)

bat = HERE / "run_mkifs.cmd"
bat.write_text(f'@echo off\r\ncall "{SDK / "qnxsdp-env.bat"}" >nul\r\ncd /d "{IMG}"\r\nmkifs -v "{HERE / "ifs_new.build"}" "{HERE / "ifs_new.bin"}"\r\n')
r = subprocess.run(["cmd", "/c", str(bat)], capture_output=True, text=True)
(HERE / "mkifs.log").write_text(r.stdout + "\n" + r.stderr)
print("mkifs exit", r.returncode)
print((r.stdout + r.stderr)[-1800:])
