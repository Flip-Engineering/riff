"""Release container sizing on a busy host, without Docker or real waiting."""

import contextlib
import io
from pathlib import Path
import tempfile
import unittest

from scripts.linux_release_jobs import select_jobs


class ReleaseJobTests(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.proc = Path(home.name) / "proc"
        (self.proc / "self").mkdir(parents=True)
        (self.proc / "self/cgroup").write_text("0::/system.slice/riff.service\n")
        (self.proc / "meminfo").write_text("MemAvailable: 67108864 kB\n")
        self.groups = Path(home.name) / "cgroup"
        self.service = self.groups / "system.slice/riff.service"
        self.service.mkdir(parents=True)
        (self.service / "cpu.max").write_text("max 100000\n")
        (self.service / "memory.max").write_text("max\n")

    def jobs(self, backend="cpu", allowed=range(64), idle=(100, 100, 100), wait=0):
        def ticks(seconds, unused):
            # Guest ticks are included in user time, the aggregate line covers
            # CPUs beyond the runner's affinity and must be ignored.
            user = seconds * (100 - wait) - unused
            fields = f"{user} 0 0 {unused} {wait * seconds} 0 0 0 {user} 0"
            (self.proc / "stat").write_text("cpu 0 0 0 0\n" + "".join(
                f"cpu{i} {fields}\n" for i in range(64)))

        ticks(0, 0)
        samples = iter(enumerate(idle, 1))
        unused = 0

        def sample(_):
            nonlocal unused
            seconds, delta = next(samples)
            unused += delta
            ticks(seconds, unused)

        with contextlib.redirect_stderr(io.StringIO()):
            return select_jobs(backend, allowed, self.proc, self.groups, sample)

    def test_busy_host_can_have_real_idle_cpu_even_at_high_load(self):
        (self.proc / "loadavg").write_text("183.11 178.98 160.12 113/7892 958755\n")
        self.assertEqual(self.jobs(idle=(7, 100, 8)), 2)
        self.assertEqual(self.jobs(idle=(0, 100, 0)), 1)

    def test_affinity_and_io_wait(self):
        self.assertEqual(self.jobs(allowed={3, 6, 7, 12}), 2)
        self.assertEqual(self.jobs(idle=(10, 10, 10), wait=90), 3)

    def test_finite_parent_cpu_quota_and_tighter_service_limit(self):
        (self.service.parent / "cpu.max").write_text("350000 100000\n")
        self.assertEqual(self.jobs(), 3)
        (self.service / "cpu.max").write_text("150000 100000\n")
        self.assertEqual(self.jobs(), 1)

    def test_available_ram_and_inherited_remaining_memory(self):
        self.assertEqual(self.jobs(), 16)
        self.assertEqual(self.jobs("cuda"), 8)
        (self.service.parent / "memory.high").write_text(str(24 << 30))
        (self.service.parent / "memory.current").write_text(str(8 << 30))
        self.assertEqual(self.jobs("cuda"), 2)
        (self.service / "memory.max").write_text(str(12 << 30))
        (self.service / "memory.current").write_text(str(4 << 30))
        self.assertEqual(self.jobs(), 2)
        (self.service.parent / "memory.current").write_text(str(25 << 30))
        self.assertEqual(self.jobs(), 1)

    def test_unknown_capacity_keeps_the_single_worker_build_available(self):
        (self.proc / "meminfo").unlink()
        self.assertEqual(self.jobs(), 1)
