"""Collect the licences of everything LexNav ships into THIRD_PARTY_NOTICES.txt (launch plan 1.5).

    uv run python scripts/third_party_notices.py            # after `pnpm build` in apps/desktop
    uv run --extra web python scripts/third_party_notices.py --web  # web build

Sources:
  * npm packages that really end up in the app: out/bundled-packages.json (written by the Vite
    plugin apps/desktop/scripts/bundled-packages.ts) + the runtime `dependencies` of package.json
  * Electron (MIT) and Chromium (LICENSES.chromium.html, shipped next to the file)
  * Python packages the core needs at runtime: ris-core and its requirements (no extras),
    read from the installed metadata of this uv environment

Fails (exit 1) if a licence is not on the allow list – then check it by hand before shipping.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps" / "desktop"

ALLOWED = {
    "MIT", "MIT-0", "ISC", "0BSD", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "BlueOak-1.0.0",
    "MPL-2.0", "PSF-2.0", "Python-2.0", "CC0-1.0", "CC-BY-4.0", "WTFPL", "Unlicense",
}
# names that appear in Python metadata / old package.json instead of SPDX ids
ALIASES = {
    "mit license": "MIT", "the mit license": "MIT", "mit": "MIT",
    "bsd": "BSD-3-Clause", "bsd license": "BSD-3-Clause", "new bsd license": "BSD-3-Clause",
    "bsd-3-clause license": "BSD-3-Clause", "3-clause bsd license": "BSD-3-Clause",
    "apache 2.0": "Apache-2.0", "apache software license": "Apache-2.0", "apache-2.0 license": "Apache-2.0",
    "apache license 2.0": "Apache-2.0", "apache license, version 2.0": "Apache-2.0",
    "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0", "mpl-2.0 license": "MPL-2.0",
    "isc license (iscl)": "ISC", "python software foundation license": "PSF-2.0",
}
CLASSIFIER = {
    "License :: OSI Approved :: MIT License": "MIT",
    "License :: OSI Approved :: BSD License": "BSD-3-Clause",
    "License :: OSI Approved :: Apache Software License": "Apache-2.0",
    "License :: OSI Approved :: ISC License (ISCL)": "ISC",
    "License :: OSI Approved :: Mozilla Public License 2.0 (MPL 2.0)": "MPL-2.0",
    "License :: OSI Approved :: Python Software Foundation License": "PSF-2.0",
}
MIT_TEXT = """MIT License (Text aus der SPDX-Vorlage, das Paket liefert keine LICENSE-Datei mit)

Copyright (c) {holder}

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""
LICENSE_FILES = re.compile(r"^(licen[cs]e|copying|notice)(\.(md|txt|markdown|rst))?$|^licen[cs]e[-_.]", re.I)


def norm(name: str) -> str:
    n = name.strip()
    return ALIASES.get(n.lower(), n)


def allowed(expr: str) -> bool:
    """SPDX expression: 'A OR B' needs one allowed, 'A AND B' needs all."""
    e = expr.strip().strip("()")
    if not e:
        return False
    if " OR " in e:
        return any(allowed(x) for x in e.split(" OR "))
    if " AND " in e:
        return all(allowed(x) for x in e.split(" AND "))
    return norm(e) in ALLOWED


def license_text(folder: Path) -> str:
    if not folder.is_dir():
        return ""
    texts = []
    for f in sorted(folder.iterdir()):
        if f.is_file() and LICENSE_FILES.match(f.name):
            texts.append(f.read_text(encoding="utf-8", errors="replace").strip())
    return "\n\n".join(texts)


# ---------------------------------------------------------------------------- npm
def npm_license(pkg: dict) -> str:
    lic = pkg.get("license")
    if isinstance(lic, dict):
        lic = lic.get("type")
    if not lic and isinstance(pkg.get("licenses"), list):
        lic = " OR ".join(x.get("type", "") for x in pkg["licenses"] if isinstance(x, dict))
    return str(lic or "")


def npm_packages(desktop: Path, web: bool = False) -> list[tuple[str, str, str, str]]:
    roots: set[Path] = set()
    bundled = desktop / ("dist/web-bundled-packages.json" if web else "out/bundled-packages.json")
    if not bundled.exists():
        command = "build:web" if web else "build"
        sys.exit(f"{bundled} fehlt – zuerst `pnpm {command}` in apps/desktop")
    for part in json.loads(bundled.read_text()).values():
        roots.update(Path(p) for p in part)
    if not web:
        app = json.loads((desktop / "package.json").read_text())
        for name in app.get("dependencies", {}):  # copied into app.asar by electron-builder
            roots.add(desktop / "node_modules" / name)
    seen: dict[str, tuple[str, str, str, str]] = {}
    for root in roots:
        root = root.resolve()
        pj = root / "package.json"
        if not pj.exists():
            continue
        pkg = json.loads(pj.read_text())
        key = f"{pkg.get('name')}@{pkg.get('version')}"
        lic, text = npm_license(pkg), license_text(root)
        if not text and lic == "MIT":  # some monorepo packages ship without their LICENSE file
            author = pkg.get("author")
            author = author.get("name") if isinstance(author, dict) else author
            text = MIT_TEXT.format(holder=author or f"the {pkg.get('name')} authors")
        seen[key] = (pkg.get("name", root.name), pkg.get("version", ""), lic, text)
    return sorted(seen.values())


# ---------------------------------------------------------------------------- python
def py_license(dist: metadata.Distribution) -> str:
    m = dist.metadata
    if m.get("License-Expression"):
        return m["License-Expression"]
    lic = (m.get("License") or "").strip()
    if lic and "\n" not in lic and len(lic) < 60:
        return norm(lic)
    for c in m.get_all("Classifier") or []:
        if c in CLASSIFIER:
            return CLASSIFIER[c]
    return lic.splitlines()[0] if lic else ""


def py_text(dist: metadata.Distribution) -> str:
    texts = []
    for f in dist.files or []:
        name = Path(str(f)).name
        if LICENSE_FILES.match(name) and ("licenses" in str(f) or ".dist-info" in str(f)):
            try:
                texts.append(Path(dist.locate_file(f)).read_text(encoding="utf-8", errors="replace").strip())
            except OSError:
                pass
    if not texts and dist.metadata.get("License") and "\n" in dist.metadata["License"]:
        texts.append(dist.metadata["License"].strip())
    return "\n\n".join(texts)


def py_packages(extra: str = "") -> list[tuple[str, str, str, str]]:
    out, todo, done = [], [("ris-core", "")], set()
    while todo:
        name, req = todo.pop()
        key = re.sub(r"[-_.]+", "-", name).lower()
        if key in done:
            continue
        done.add(key)
        try:
            dist = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            if ";" in req:  # environment marker (e.g. python_version < "3.11") – not needed here
                continue
            raise
        if key != "ris-core":
            out.append((dist.metadata["Name"], dist.version, py_license(dist), py_text(dist)))
        for req in dist.requires or []:
            opt = re.search(r"""extra\s*==\s*['"]([^'"]+)['"]""", req)
            if opt:
                if key != "ris-core" or opt[1] != extra:
                    continue
                req = req.split(";", 1)[0]
            todo.append((re.split(r"[\s;<>=!~\[(]", req, maxsplit=1)[0], req))
    return sorted(out)


# ---------------------------------------------------------------------------- output
def section(title: str, rows: list[tuple[str, str, str, str]]) -> list[str]:
    lines = ["", "=" * 78, title, "=" * 78]
    for name, version, lic, text in rows:
        lines += ["", "-" * 78, f"{name} {version} – {lic or 'unbekannt'}", "-" * 78]
        lines.append(text or f"(kein Lizenztext im Paket; Lizenz: {lic})")
    return lines


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path)
    ap.add_argument("--web", action="store_true")
    args = ap.parse_args()
    default_out = "dist/web/drittlizenzen" if args.web else "build/THIRD_PARTY_NOTICES.txt"
    out = args.out or DESKTOP / default_out

    npm = npm_packages(DESKTOP, web=args.web)
    py = py_packages("web" if args.web else "")
    electron = []
    if not args.web:
        electron_dir = DESKTOP / "node_modules" / "electron"
        electron_pkg = json.loads((electron_dir / "package.json").read_text())
        electron = [("electron", electron_pkg["version"], "MIT",
                     license_text(electron_dir / "dist") or license_text(electron_dir))]

    bad = [(n, v, lic) for n, v, lic, _ in [*npm, *py, *electron] if not allowed(lic)]
    if bad:
        for n, v, lic in bad:
            print(f"Lizenz nicht erlaubt/unbekannt: {n} {v}: {lic!r}", file=sys.stderr)
        return 1

    lines = [
        "LexNav – Lizenzen von Drittkomponenten",
        "",
        "LexNav enthält die folgenden Komponenten Dritter. Sie stehen unter ihren eigenen Lizenzen;",
        "die Lizenztexte folgen.",
    ]
    if args.web:
        lines += section("npm-Pakete (Web-App)", npm)
    else:
        lines += [
            "Die Lizenzen von Chromium (Teil von Electron) stehen in der Datei",
            "LICENSES.chromium.html, die neben dieser Datei liegt.",
            "",
            f"Electron: 1 · npm-Pakete: {len(npm)} · Python-Pakete: {len(py)}",
        ]
        lines += section("Electron", electron)
        lines += section("npm-Pakete (Desktop-App)", npm)
        lines += section("Python-Pakete (Kern ris_core)", py)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"{out} – {len(npm)} npm, {len(py)} Python geprüft, {len(electron)} Electron")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
