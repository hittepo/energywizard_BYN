"""Rebuild from the tracked runtime sources of a development checkout.

If working on the distribution branch, first apply the included runtime.patch
to the base commit listed in DOCS.md. Installation itself requires neither Git
nor this script. Only tracked files in the three runtime trees are included.
"""
from pathlib import Path
import gzip
import io
import subprocess
import tarfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
BASE = "2094faa60f0953dde1143765556614fcecf67fc9"
TREES = ["smartbox", "webdashboard", "ewapp"]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def package():
    changes = git("diff", "--no-ext-diff", "--no-color", BASE, "--", *TREES)
    if b"EW_BYN_ADDON" not in changes:
        raise SystemExit("Apply runtime.patch to the original runtime first")
    (HERE / "runtime.patch").write_bytes(changes)
    requirements = (ROOT / "smartbox/requirements.txt").read_text(encoding="utf-8")
    (HERE / "requirements.txt").write_bytes((requirements.rstrip() + '\nuvicorn[standard]\npillow\n').encode())
    sources = git("ls-files", "-z", "--", "LICENSE", *TREES).decode().split("\x00")
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w") as tar:
        for name in sorted(filter(None, sources)):
            src = ROOT / name
            assert not src.is_symlink() and src.suffix not in (".env", ".pem", ".key", ".sqlite", ".pyc")
            data = src.read_bytes()
            if b"\x00" not in data:
                data = data.replace(b"\r\n", b"\n")
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    (HERE / "source.tar.gz").write_bytes(gzip.compress(archive.getvalue(), mtime=0))
    import re
    version = re.search(r'^version: "([0-9.]+)"', (HERE / "config.yaml").read_text(encoding="utf-8"), re.M)[1]
    target = ROOT.parent / f"EnergyWizard-BYN-F730-{version}.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as out:
        for name in ("config.yaml", "Dockerfile", "run.sh", "byn_profile.py", "runtime_byn.py",
                     "requirements.txt", "source.tar.gz", "runtime.patch", "DOCS.md", "README.md",
                     "build_package.py", "test_byn_addon.py"):
            out.write(HERE / name, "energywizard_byn/" + name)
    print(target)


if __name__ == "__main__":
    package()
