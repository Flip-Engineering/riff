"""Choose a compile width for one Linux release container on the shared runner."""

import os
from pathlib import Path
from statistics import median
import sys
import time


def cpu_ticks(proc, allowed):
    # Linux counts guest time in user/nice already. Neither I/O wait nor
    # stolen time is available to another compiler.
    ticks = {}
    for row in (proc / "stat").read_text().splitlines():
        name, *values = row.split()
        if name.startswith("cpu") and name[3:].isdigit() and int(name[3:]) in allowed:
            fields = list(map(int, values[:8]))
            ticks[name] = (fields[3], sum(fields))
    return ticks


def idle_cpus(proc, allowed, sleep):
    # Three short intervals exclude a transient spike or lull.
    before = cpu_ticks(proc, allowed)
    idle = []
    for _ in range(3):
        sleep(1)
        after = cpu_ticks(proc, allowed)
        total_idle = 0.0
        for name in before.keys() & after.keys():
            ticks = after[name][1] - before[name][1]
            if ticks > 0:
                total_idle += max(0, after[name][0] - before[name][0]) / ticks
        idle.append(total_idle)
        before = after
    return median(idle)


def available(proc, groups, cpus):
    ram = next(int(line.split()[1]) * 1024 for line in (proc / "meminfo").read_text().splitlines()
               if line.startswith("MemAvailable:"))
    # Account for limits inherited from systemd service and slice cgroups.
    for row in (proc / "self/cgroup").read_text().splitlines():
        if not row.startswith("0::/"):
            continue
        path = groups
        for component in Path(row[3:]).parts[1:]:
            if component == "..":
                raise ValueError("unavailable cgroup hierarchy")
            path /= component
            if (path / "cpu.max").is_file():
                quota, period = (path / "cpu.max").read_text().split()
                if quota != "max":
                    cpus = min(cpus, int(quota) // int(period))
            for limit in ("memory.high", "memory.max"):
                if (path / limit).is_file():
                    value = (path / limit).read_text().strip()
                    if value != "max":
                        used = int((path / "memory.current").read_text())
                        ram = min(ram, int(value) - used)
    return cpus, max(0, ram)


def select_jobs(backend, allowed, proc=Path("/proc"), groups=Path("/sys/fs/cgroup"), sleep=time.sleep):
    try:
        idle = idle_cpus(proc, allowed, sleep)
        cpus, ram = available(proc, groups, len(allowed))
    except (OSError, ValueError, IndexError, StopIteration) as error:
        print(f"Unable to sample release capacity ({error}), using one job", file=sys.stderr)
        return 1

    # Leave half the idle CPU time and available memory to other work.
    # These are scheduling estimates, not container memory limits.
    gib = ram / 2**30
    gib_per_job = {"cpu": 2, "cuda": 4}[backend]
    jobs = max(1, min(cpus, int(idle / 2), int(gib / (2 * gib_per_job))))
    print(f"Building {backend} with {jobs} jobs: {idle:.1f} idle CPUs, "
          f"{cpus} eligible CPUs, {gib:.1f} GiB available", file=sys.stderr)
    return jobs


if __name__ == "__main__":
    print(select_jobs(sys.argv[1], os.sched_getaffinity(0)))
