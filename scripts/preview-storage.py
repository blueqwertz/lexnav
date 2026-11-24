"""Read-only free-space check for the Tailnet preview (data, backups, releases)."""

import argparse
import json
import os
import sys
from pathlib import Path

GIB = 1024**3
# Warn below 3 GiB or 12 %, critical below 1.5 GiB or 6 %. A release build needs
# about 1 GiB of scratch space, a kept release about 0.2 GiB, and the backup and
# SQLite VACUUM/backup copies need about twice the largest database.
WARN_BYTES, CRIT_BYTES = 3 * GIB, int(1.5 * GIB)
WARN_PERCENT, CRIT_PERCENT = 12.0, 6.0
RANK = {"ok": 0, "warn": 1, "unknown": 2, "crit": 3}
EXIT = {"ok": 0, "warn": 1, "crit": 2, "unknown": 3}
ACTION = {
    "ok": "Keine Maßnahme nötig.",
    "warn": "Platz schaffen: alte Releases, Journal (journalctl --vacuum-size) und Docker-Reste prüfen; Sicherungen nicht von Hand löschen.",
    "crit": "Sofort Platz schaffen oder Datenträger vergrößern, bevor Sicherung, Auslieferung oder Datenbank scheitern.",
    "unknown": "Messwert nicht ermittelbar: Pfad und Rechte prüfen (df -P, ls -ld), danach erneut ausführen.",
}


def measure(label, path):
    try:
        st = os.statvfs(path)
        device = os.stat(path).st_dev
    except OSError as error:
        return {"name": label, "state": "unknown", "reason": type(error).__name__}
    total, free = st.f_blocks * st.f_frsize, st.f_bavail * st.f_frsize
    if total <= 0:
        return {"name": label, "state": "unknown", "reason": "no capacity reported"}
    percent = 100 * free / total
    state = "ok"
    if free < WARN_BYTES or percent < WARN_PERCENT:
        state = "warn"
    if free < CRIT_BYTES or percent < CRIT_PERCENT:
        state = "crit"
    return {"name": label, "state": state, "device": device, "free_bytes": free,
            "total_bytes": total, "free_percent": round(percent, 1)}


def check(paths):
    results = [measure(label, path) for label, path in paths]
    worst = max((r["state"] for r in results), key=RANK.get, default="unknown")
    return worst, results


def render(worst, results):
    parts = []
    for r in results:
        if r["state"] == "unknown":
            parts.append(f"{r['name']}=unknown({r['reason']})")
        else:
            parts.append(f"{r['name']}={r['state']} free={r['free_bytes'] // 1024**2}MiB ({r['free_percent']}%)")
    return f"storage {worst.upper()}: {'; '.join(parts)}. {ACTION[worst]}"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("/var/lib/lexnav-preview"))
    parser.add_argument("--backups", type=Path, default=Path("/var/backups/lexnav-preview"))
    parser.add_argument("--releases", type=Path,
                        default=Path.home() / ".local/share/lexnav-preview/releases")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args(argv)
    worst, results = check([("data", args.data), ("backups", args.backups),
                            ("releases", args.releases)])
    if args.json:
        print(json.dumps({"state": worst, "paths": results, "action": ACTION[worst]}))
    else:
        print(render(worst, results))
    return EXIT[worst]


if __name__ == "__main__":
    sys.exit(main())
