#!/usr/bin/env python3
"""Exercise a release install, real HTTP startup, and fallback without model downloads."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import install


def check_score(port, target):
    """The unpacked Studio must render without a checkout or an npm install."""
    modules = target / "node_modules"
    if (modules / "playwright").exists():
        raise RuntimeError("The release contains development dependencies.")
    for notice in ("abcjs/LICENSE.md", "walzerjs/LICENSE", "walzerjs/THIRD_PARTY_NOTICES.txt"):
        if not (modules / notice).is_file():
            raise RuntimeError(f"Missing runtime notice: {notice}")
    score = {"abc": "X:1\nL:1/4\nK:C\nCDEF|", "sound": "pluck"}
    endpoint = f"http://127.0.0.1:{port}/api/v1/operations/walzer.render"
    request = urllib.request.Request(endpoint, json.dumps(score).encode(),
                                     headers={"X-Riff-Request": "1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request) as response:
            take = json.load(response)
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Walzer render failed: {error.read().decode(errors='replace')}") from error
    if take["notes"] != 4 or take["rate"] != 48000 or not take["frames"]:
        raise RuntimeError("The installed Studio did not render the score.")
    print("PASS bundled Walzer score rendered in the installed Studio")


def check(archive, with_walzer=False):
    archive = Path(archive).resolve()
    version = (ROOT / "VERSION").read_text().strip()
    release = {"version": version, "name": archive.name, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()}
    with tempfile.TemporaryDirectory(prefix="riff-install-check-") as directory:
        root = Path(directory)
        target = install.stage_release(root, release, archive=archive)
        install.activate(root, target)
        shutil.copyfile(target / "launcher.py", root / "launcher.py")
        library = root / "workspace/data"; library.mkdir(parents=True)
        sentinel = library / "keep.txt"; sentinel.write_text("existing library")
        # A broken candidate must restore the working release before opening it.
        candidate = root / "releases/999.0.0"; candidate.mkdir()
        (candidate / "studio.py").write_text("raise RuntimeError('incomplete candidate')\n")
        install.activate(root, candidate)
        with socket.socket() as address:
            address.bind(("127.0.0.1", 0)); port = address.getsockname()[1]
        log_path = root / "startup.log"
        with log_path.open("w") as log:
            child = subprocess.Popen([sys.executable, str(root / "launcher.py"), "--no-open", "--port", str(port)], stdout=log, stderr=log)
            try:
                # Wait for the launcher's own health response with no wall-clock deadline, so a
                # loaded host cannot fail the check. A launcher that exits ends the wait with its
                # log; one that hangs is stopped by the CI job's timeout.
                while True:
                    if child.poll() is not None: raise RuntimeError(log_path.read_text())
                    try:
                        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health") as response: health = json.load(response)
                        break
                    except (urllib.error.URLError, ConnectionError):
                        time.sleep(.1)
                assert health["app"] == "Riff", health
                assert json.loads((root / "current.json").read_text())["version"] == version
                assert sentinel.read_text() == "existing library"
                print("PASS verified archive, installed HTTP startup, fallback, persistent workspace")
                if with_walzer:
                    check_score(port, target)
            finally:
                child.terminate(); child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("--with-walzer", action="store_true", help="Render from the bundled score runtime")
    args = parser.parse_args()
    check(args.archive, with_walzer=args.with_walzer)
