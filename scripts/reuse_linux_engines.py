"""Stage verified engines from the last Riff release when the native build is unchanged."""

import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from install import version_tuple

REPOSITORY = "Flip-Engineering/riff"
# The release container runs setup_engine.py --compile-only without the compile queue.
# Both the pinned container image and the compiler / CUDA flags live in these inputs.
BUILD_FILES = {
    "sources.json", "setup_engine.py", "paths.py", "platform_support.py", "engine_devices.py",
    "scripts/build_linux_engine.sh", "scripts/build_linux_engine_inside.sh",
    "scripts/checkpoint_sha_identity.py", "scripts/cuda_host_compiler.py",
}


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def release_assets(destination, version):
    release = json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{REPOSITORY}/releases/latest"], timeout=30))
    tag = release["tag_name"]
    if (release["draft"] or release["prerelease"] or not tag.startswith("v")
            or version_tuple(tag) >= version_tuple(version)):
        raise ValueError("no earlier published release")
    digests = {asset["name"]: asset["digest"] for asset in release["assets"]}

    def download(name):
        target = destination / name
        subprocess.run(["gh", "release", "download", tag, "--repo", REPOSITORY,
                        "--pattern", name, "--output", str(target)], check=True, timeout=120)
        if digests[name] != "sha256:" + digest(target):
            raise ValueError(f"{name} differs from its published asset digest")
        return target

    sums = download("SHA256SUMS").read_text()
    checksums = {name: checksum for checksum, name in (line.split() for line in sums.splitlines())}

    def verified(name):
        if "sha256:" + checksums[name] != digests[name]:
            raise ValueError(f"{name} differs from the release manifest")
        return download(name)

    return tag[1:], verified


def same_inputs(archive, version):
    with tarfile.open(archive, "r:gz") as source:
        names = {item.name for item in source if item.isfile() and item.name.startswith("patches/")}
        patches = {p.relative_to(ROOT).as_posix() for p in (ROOT / "patches").rglob("*") if p.is_file()}
        if names != patches or source.extractfile("VERSION").read().decode().strip() != version:
            return False
        return all(source.extractfile(name).read() == (ROOT / name).read_bytes()
                   for name in sorted(BUILD_FILES | patches))


def retarget(archive, output, previous, version, backend):
    """Keep the binary payload and every file hash intact. Record the release of origin."""
    with tarfile.open(archive, "r:gz") as source:
        receipt = json.load(source.extractfile("engine/engine.json"))
        if (receipt["riff_version"] != previous or receipt["backend"] != backend
                or receipt["built_on"] != "ubuntu:24.04" or receipt["platform"] != "linux-x64"):
            raise ValueError("unexpected engine origin")
        receipt["built_for"] = receipt.get("built_for", previous)
        receipt["reused_from"] = {"version": previous, "sha256": digest(archive)}
        receipt["riff_version"] = version
        metadata = json.dumps(receipt, sort_keys=True, indent=2).encode() + b"\n"
        with output.open("wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", filename="", mtime=0, compresslevel=6) as zipped, \
                tarfile.open(fileobj=zipped, mode="w") as target:
            for member in source:
                if member.name == "engine/engine.json":
                    member.size = len(metadata)
                    target.addfile(member, io.BytesIO(metadata))
                else:
                    target.addfile(member, source.extractfile(member) if member.isfile() else None)


def stage(destination):
    version = (ROOT / "VERSION").read_text().strip()
    if os.environ.get("RIFF_ENGINE_IMAGE"):
        print("Custom build image requested. Rebuilding from source.")
        return
    prebuilt = os.environ.get("RIFF_PREBUILT_ENGINES")
    names = {backend: f"riff-engine-{backend}-linux-x64-v{version}.tar.gz" for backend in ("cpu", "cuda")}
    needed = {backend: name for backend, name in names.items()
              if not prebuilt or not (Path(prebuilt) / name).is_file()}
    if not needed:
        return
    destination.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        tmp = Path(tmp)
        previous, download = release_assets(tmp, version)
        if not same_inputs(download(f"riff-v{previous}.tar.gz"), previous):
            print(f"Native build inputs changed since {previous}. Rebuilding from source.")
            return
        for backend, name in needed.items():
            try:
                source = download(f"riff-engine-{backend}-linux-x64-v{previous}.tar.gz")
                target = tmp / name
                retarget(source, target, previous, version, backend)
                # Use the guest installer's native identity, member and file hash checks.
                check = subprocess.run([
                    sys.executable, "-c",
                    "import setup_engine,sys; setup_engine.prepare_prebuilt(*sys.argv[1:], "
                    "download_models=False, activate=False, probe=False)",
                    backend, str(target), digest(target)
                ], cwd=ROOT, env={**os.environ, "RIFF_HOME": str(tmp / "verify")}, capture_output=True, text=True)
                if check.returncode:
                    raise ValueError(check.stderr.strip().splitlines()[-1] if check.stderr.strip() else "verification failed")
                target.replace(destination / name)
                print(f"Verified {backend} engine from v{previous} for v{version}")
            except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError) as error:
                print(f"Build {backend} from source: {error}")


if __name__ == "__main__":
    try:
        stage(Path(sys.argv[1]).resolve())
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.SubprocessError) as error:
        print(f"No reusable release. Build both engines from source: {error}")
