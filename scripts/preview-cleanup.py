"""Weekly storage hygiene for the Tailnet preview host.

Removes only LexNav-owned leftovers: /tmp entries named ``lexnav-*`` (older than
--min-age-hours, owned by the current user, symlinks never followed), stale
``.deploy.*`` scratch dirs and releases beyond the retained three, and Docker
containers/images whose name starts with ``lexnav``. Everything else is never
touched. Journal lines carry only counts, sizes and LexNav path names.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

LIMIT_PERCENT = 75.0
KEEP_RELEASES = 3
SHA = re.compile(r"^[0-9a-f]{40}$")


def usage_percent(path):
    """Used share like ``df`` reports it: used / (used + available)."""
    st = os.statvfs(path)
    used = (st.f_blocks - st.f_bfree) * st.f_frsize
    avail = st.f_bavail * st.f_frsize
    return round(100 * used / (used + avail), 1) if used + avail else 0.0


def size_of(path):
    path = Path(path)
    if path.is_symlink() or not path.is_dir():
        try:
            return path.lstat().st_size
        except OSError:
            return 0
    total = 0
    for root, dirs, files in os.walk(path):
        for name in dirs + files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
    return total


def remove(path, dry_run):
    if dry_run:
        return True
    try:
        if path.is_symlink() or not path.is_dir():
            path.unlink()
        else:
            shutil.rmtree(path)
        return True
    except OSError:
        return False


def stale_tmp(tmp, min_age_hours, now):
    """LexNav work dirs/files directly below tmp: prefix ``lexnav-``, own uid, old."""
    found = []
    for entry in sorted(tmp.glob("lexnav-*")):
        try:
            st = entry.lstat()
        except OSError:
            continue
        if st.st_uid != os.getuid() or now - st.st_mtime < min_age_hours * 3600:
            continue
        found.append(entry)
    return found


def stale_scratch(preview, now, min_age_hours):
    found = []
    for entry in sorted(preview.glob(".deploy.*")) if preview.is_dir() else []:
        try:
            st = entry.lstat()
        except OSError:
            continue
        if st.st_uid == os.getuid() and now - st.st_mtime >= max(min_age_hours, 1) * 3600:
            found.append(entry)
    return found


def old_releases(releases, backup_link):
    """40-hex release dirs beyond the newest KEEP_RELEASES; backup-release target is kept."""
    if not releases.is_dir():
        return []
    dirs = [d for d in releases.iterdir() if SHA.match(d.name) and d.is_dir() and not d.is_symlink()]
    dirs.sort(key=lambda d: d.stat().st_mtime, reverse=True)
    protected = set()
    if backup_link is not None and backup_link.is_symlink():
        protected.add(backup_link.resolve())
    return [d for d in dirs[KEEP_RELEASES:] if d.resolve() not in protected]


def docker_leftovers(docker, dry_run):
    """Remove exited ``lexnav*`` containers and unused ``lexnav*`` images. Returns (items, freed_bytes)."""
    removed = []

    def run(*args):
        return subprocess.run([docker, *args], capture_output=True, text=True, timeout=120)

    try:
        ps = run("ps", "-a", "--filter", "status=exited", "--filter", "name=^lexnav",
                 "--format", "{{.ID}} {{.Names}}")
        if ps.returncode != 0:
            return None
        for line in ps.stdout.splitlines():
            cid, _, name = line.partition(" ")
            if name.startswith("lexnav"):
                if dry_run or run("rm", cid).returncode == 0:
                    removed.append(f"container {name}")
        images = run("images", "--format", "{{.ID}} {{.Repository}}:{{.Tag}}")
        if images.returncode != 0:
            return removed
        in_use = set(run("ps", "-a", "--format", "{{.Image}}").stdout.split())
        for line in images.stdout.splitlines():
            iid, _, ref = line.partition(" ")
            if not ref.startswith("lexnav") or ref in in_use or any(u and iid.startswith(u) for u in in_use):
                continue
            if dry_run or run("rmi", iid).returncode == 0:
                removed.append(f"image {ref}")
    except (OSError, subprocess.SubprocessError):
        return None
    return removed


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tmp", type=Path, default=Path("/tmp"))
    parser.add_argument("--preview", type=Path, default=Path.home() / ".local/share/lexnav-preview")
    parser.add_argument("--measure", type=Path, default=Path("/"), help="path whose filesystem is measured")
    parser.add_argument("--min-age-hours", type=float, default=24.0,
                        help="only remove /tmp leftovers older than this (0 = all own lexnav-* entries)")
    parser.add_argument("--no-docker", action="store_true")
    parser.add_argument("--docker", default=shutil.which("docker") or "docker")
    parser.add_argument("--limit", type=float, default=LIMIT_PERCENT)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)

    now = time.time()
    before = usage_percent(args.measure)
    removed, freed = [], 0
    candidates = [("tmp", p) for p in stale_tmp(args.tmp, args.min_age_hours, now)]
    candidates += [("scratch", p) for p in stale_scratch(args.preview, now, args.min_age_hours)]
    candidates += [("release", p) for p in old_releases(args.preview / "releases", args.preview / "backup-release")]
    for kind, path in candidates:
        size = size_of(path)
        if remove(path, args.dry_run):
            removed.append(f"{kind} {path.name} {size // 1024**2}MiB")
            freed += size
    if not args.no_docker:
        docker = docker_leftovers(args.docker, args.dry_run)
        if docker is None:
            print("<5>storage-cleanup docker=skipped")
        else:
            removed += docker
    after = usage_percent(args.measure)
    over = after > args.limit
    lines = [f"storage-cleanup {'dry-run ' if args.dry_run else ''}before={before}% after={after}% "
             f"limit={args.limit:g}% removed={len(removed)} freed={freed // 1024**2}MiB"]
    lines += [f"storage-cleanup removed {item}" for item in removed]
    if over:
        lines.append(f"<4>storage-cleanup WARNING: {after}% used, above the {args.limit:g}% limit even after "
                     "cleanup. Free space manually (foreign files are never touched).")
    if args.json:
        print(json.dumps({"before": before, "after": after, "removed": removed, "freed_bytes": freed,
                          "over_limit": over}))
    else:
        print("\n".join(lines))
    return 1 if over else 0


if __name__ == "__main__":
    sys.exit(main())
