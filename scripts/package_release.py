#!/usr/bin/env python3
"""Build a curated, reproducible application archive without workspace data."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from install import version_tuple

ROOT_FILES = '''.gitattributes .gitignore VERSION LICENSE NOTICE.md README.md DESIGN.md CONTRIBUTING.md
Riff.command acoustic_artifacts.py build.sh capabilities.py fetch-models.py genres.py inspiration.py install.py keychain.py launcher.py
families.py maintenance.py loras.py lora_format.py engine_devices.py model_admission.py model_options.py network_access.py operations.py paths.py platform_support.py review_client.py review_recipe.py reviews.py timings.py
run.py score_artifacts.py setup_engine.py setup-writer.sh sources.json studio.py studio_core.py symbolic.py video.py warm_engine.py
walzer.mjs walzer_take.py examples/river.music.js writer.py lyrics.txt requirements-writer.lock package.json package-lock.json design-seed.txt'''.split()
PUBLIC_DOCS = '''adapters.md agent-operations.md loras-api.md yue2-lora-research.md lora-validation.md evidence/yue2-lora-cpu-2026-10-19.json install.md capabilities.md branding.md validation.md project-todo.md architecture-direction.md yue2-capability-audit.md acoustic-recovery.md native/acoustic-checkpoint-format.md
studio.png composition.png studio-mobile.png export-performance.md'''.split()


def public_files():
    files = [ROOT / name for name in ROOT_FILES] + [ROOT / "docs" / name for name in PUBLIC_DOCS]
    for directory in ("web", "patches", "scripts", "tests", ".github", "site"):
        files += [path for path in (ROOT / directory).rglob("*") if path.is_file()
                  and "__pycache__" not in path.parts and path.name != ".DS_Store"]
    # Desktop build trees contain downloaded dependencies and private acceptance
    # evidence. Publish their tracked source only, never a recursive build tree.
    tracked = subprocess.check_output(["git", "ls-files", "-z", "--", "desktop", "installer", "runtime"], cwd=ROOT)
    files += [ROOT / name for name in tracked.decode().split("\0") if name]
    for path in files:
        if not path.is_file() or path.is_symlink():
            raise ValueError(f"Expected a regular release file: {path.relative_to(ROOT)}")
    return sorted(set(files))


def score_runtime(stage):
    """Only the locked score packages from a clean install, including their notices."""
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(ROOT / name, stage / name)
    subprocess.run(["npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
                    "--engine-strict", "--no-bin-links"], cwd=stage, check=True)
    modules = stage / "node_modules"
    files = []
    for package in ("abcjs", "walzerjs"):
        folder = modules / package
        if folder.is_symlink() or not (folder / "package.json").is_file():
            raise ValueError(f"Missing score runtime package: {package}")
        for path in sorted(folder.rglob("*")):
            if path.is_symlink() or not (path.is_file() or path.is_dir()):
                raise ValueError(f"Unexpected score runtime entry: {path.relative_to(stage)}")
            if path.is_file():
                files.append((path, path.relative_to(stage).as_posix()))
    return files


def build(with_walzer=False):
    version = (ROOT / "VERSION").read_text().strip(); version_tuple(version)
    if json.loads((ROOT / "package.json").read_text())["version"] != version:
        raise ValueError("VERSION and package.json disagree")
    files = public_files()
    tracked = set(subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0"))
    unexpected = [str(path.relative_to(ROOT)) for path in files if str(path.relative_to(ROOT)) not in tracked]
    if unexpected:
        raise ValueError("Untracked files in release directories: " + ", ".join(unexpected))
    epoch = int(os.environ.get("SOURCE_DATE_EPOCH") or subprocess.check_output(["git", "log", "-1", "--format=%ct"], cwd=ROOT))
    destination = ROOT / "dist"; destination.mkdir(exist_ok=True)
    archive = destination / f"riff-v{version}.tar.gz"
    entries = [(path, path.relative_to(ROOT).as_posix()) for path in files]
    with tempfile.TemporaryDirectory(prefix="riff-runtime-") as stage:
        if with_walzer:
            entries.extend(score_runtime(Path(stage)))
        write_archive(archive, entries, epoch)
    installer = destination / "install.py"; shutil.copyfile(ROOT / "install.py", installer)
    lines = [hashlib.sha256(path.read_bytes()).hexdigest() + "  " + path.name for path in (archive, installer)]
    (destination / "SHA256SUMS").write_text("\n".join(lines) + "\n")
    print(archive)
    return archive


def write_archive(archive, entries, epoch):
    with archive.open("wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", filename="", mtime=epoch) as compressed, tarfile.open(fileobj=compressed, mode="w") as tar:
        for path, name in entries:
            item = tar.gettarinfo(str(path), arcname=name)
            item.mtime, item.uid, item.gid, item.uname, item.gname = epoch, 0, 0, "", ""
            item.mode = 0o755 if os.access(path, os.X_OK) else 0o644
            with path.open("rb") as stream: tar.addfile(item, stream)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--with-walzer", action="store_true", help="Bundle the locked JavaScript score runtime")
    build(with_walzer=parser.parse_args().with_walzer)
