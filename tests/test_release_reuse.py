"""Exercise release reuse with two small engine archives and the real guest verifier."""

import hashlib
import io
import json
import os
from pathlib import Path
import platform
import tarfile
import tempfile
import unittest
from unittest import mock

import setup_engine
from scripts import reuse_linux_engines as reuse


def archive(path, entries):
    with tarfile.open(path, "w:gz") as tar:
        for name, data in entries.items():
            item = tarfile.TarInfo(name)
            item.size = len(data)
            tar.addfile(item, io.BytesIO(data))
    return path


class ReleaseReuseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.out = self.work / "out"
        self.version = (reuse.ROOT / "VERSION").read_text().strip()
        self.previous = "0.1.0"
        self.source = {name: (reuse.ROOT / name).read_bytes() for name in reuse.BUILD_FILES}
        for path in (reuse.ROOT / "patches").rglob("*"):
            if path.is_file():
                self.source[path.relative_to(reuse.ROOT).as_posix()] = path.read_bytes()
        self.source["VERSION"] = self.previous.encode()
        self.src = archive(self.work / f"riff-v{self.previous}.tar.gz", self.source)
        env = mock.patch.dict(os.environ, RIFF_ENGINE_IMAGE="", RIFF_PREBUILT_ENGINES="")
        env.start()
        self.addCleanup(env.stop)

    def engine(self, backend, corrupt=False):
        cli = b"a small test engine"
        receipt = {"schema": "riff.prebuilt-engine.v1", "riff_version": self.previous,
                   "built_on": "ubuntu:24.04", "platform": "linux-x64", "backend": backend,
                   "engine": setup_engine.fingerprint(reuse.ROOT) + "-" + backend,
                   "files": {"audiocpp_cli": hashlib.sha256(cli).hexdigest()}}
        return archive(self.work / f"riff-engine-{backend}-linux-x64-v{self.previous}.tar.gz",
                       {"engine/engine.json": json.dumps(receipt).encode(),
                        "engine/audiocpp_cli": b"corrupt" if corrupt else cli})

    def test_changed_patch_or_compiler_or_image_forces_build_before_downloading_binaries(self):
        for name in ("sources.json", "scripts/build_linux_engine.sh", "scripts/build_linux_engine_inside.sh",
                     "scripts/cuda_host_compiler.py", "patches/added.patch"):
            with self.subTest(name=name):
                archive(self.src, {**self.source, name: b"changed"})
                download = mock.Mock(return_value=self.src)
                with mock.patch.object(reuse, "release_assets", return_value=(self.previous, download)):
                    reuse.stage(self.out)
                download.assert_called_once_with(self.src.name)
                self.assertEqual(list(self.out.iterdir()), [])

    def test_prebuilt_engines_take_precedence_and_custom_image_requests_a_build(self):
        with mock.patch.object(reuse, "release_assets") as metadata:
            with mock.patch.dict(os.environ, RIFF_ENGINE_IMAGE="ubuntu:24.04"):
                reuse.stage(self.out)
            with mock.patch.dict(os.environ, RIFF_PREBUILT_ENGINES=str(self.work)):
                for backend in ("cpu", "cuda"):
                    (self.work / f"riff-engine-{backend}-linux-x64-v{self.version}.tar.gz").touch()
                reuse.stage(self.out)
            metadata.assert_not_called()

    def test_github_asset_and_checksums_must_both_match(self):
        sums = self.work / "SHA256SUMS"
        sums.write_text("0" * 64 + "  " + self.src.name + "\n")
        release = {"tag_name": "v" + self.previous, "draft": False, "prerelease": False,
                   "assets": [{"name": p.name, "digest": "sha256:" + reuse.digest(p)} for p in (sums, self.src)]}
        with mock.patch.object(reuse.subprocess, "check_output", return_value=json.dumps(release)), \
                mock.patch.object(reuse.subprocess, "run"):
            _, verified = reuse.release_assets(self.work, self.version)
            with self.assertRaisesRegex(ValueError, "manifest"):
                verified(self.src.name)
            sums.write_text("changed after publication")
            with self.assertRaisesRegex(ValueError, "asset digest"):
                reuse.release_assets(self.work, self.version)

    def test_repackage_preserves_original_release_and_payload_across_two_tags(self):
        original = self.engine("cpu")
        next_one = self.work / "next.tar.gz"
        third = self.work / "third.tar.gz"
        reuse.retarget(original, next_one, self.previous, "0.2.0", "cpu")
        reuse.retarget(next_one, third, "0.2.0", "0.3.0", "cpu")
        with tarfile.open(third) as package:
            receipt = json.load(package.extractfile("engine/engine.json"))
            self.assertEqual(receipt["built_for"], self.previous)
            self.assertEqual(receipt["riff_version"], "0.3.0")
            self.assertEqual(receipt["reused_from"], {"version": "0.2.0", "sha256": reuse.digest(next_one)})
            self.assertEqual(package.extractfile("engine/audiocpp_cli").read(), b"a small test engine")
        with self.assertRaisesRegex(ValueError, "origin"):
            reuse.retarget(next_one, third, "0.2.0", "0.3.0", "cuda")

    @unittest.skipUnless(platform.system() == "Linux" and platform.machine() in ("x86_64", "AMD64"),
                         "guest engines target Linux x64")
    def test_invalid_cuda_files_leave_cpu_available_and_cuda_to_compile(self):
        self.engine("cpu")
        self.engine("cuda", corrupt=True)
        with mock.patch.object(reuse, "release_assets", return_value=(self.previous, self.work.joinpath)):
            reuse.stage(self.out)
        self.assertEqual([path.name for path in self.out.iterdir()],
                         [f"riff-engine-cpu-linux-x64-v{self.version}.tar.gz"])
