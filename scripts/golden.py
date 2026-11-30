"""Record the golden cases of the bridge protocol (launch plan K.1) into tests/fixtures/golden.

    uv run --locked --extra web python scripts/golden.py            replay the stored upstream
                                                                    answers (no network), rewrite
                                                                    the expected messages
    uv run --locked --extra web python scripts/golden.py --live     record the upstream answers
                                                                    anew (needs network)
    … scripts/golden.py [--live] law_session versions               only these cases

Cases: tests/golden_cases.py, format and harness: tests/golden_harness.py. The TypeScript core
replays the same files (packages/core: `pnpm golden`).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests"))

from golden_cases import CASES  # noqa: E402
from golden_harness import GOLDEN, load, record, save  # noqa: E402

from ris_core.bridge import Bridge  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--live", action="store_true", help="Antworten der Quellen neu aufnehmen (Netz)")
    ap.add_argument("names", nargs="*")
    args = ap.parse_args()
    unknown = set(args.names) - {c.name for c in CASES}
    if unknown:
        sys.exit(f"Unbekannte Fälle: {', '.join(sorted(unknown))}")
    for case in CASES:
        if args.names and case.name not in args.names:
            continue
        path = GOLDEN / f"{case.name}.json"
        http = None if args.live or not path.exists() else load(case.name)["http"]
        if http is None and not args.live:
            sys.exit(f"{case.name}: noch keine Aufnahme – mit --live aufnehmen")
        data = record(case, http, live=args.live)
        out = save(data)
        print(f"{case.name}: {len(data['steps'])} Schritte, {len(data['http'])} Antworten, "
              f"{out.stat().st_size // 1024} KiB")
    covered = {op for p in GOLDEN.glob("*.json") for op in load(p.stem)["ops"]}
    missing = [op for op in Bridge.OPS if op not in covered]
    if missing:
        print("Ops ohne goldenen Fall:", ", ".join(missing))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
