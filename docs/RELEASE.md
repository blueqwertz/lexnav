# Release (Launch-Plan 2.6, Teilstand)

**Version:** Quelle ist `packages/ris_core/src/ris_core/_version.py`. Der Kern und die Bridge
lesen sie von dort; `/health` und die Desktop-App (`app.getVersion()` aus `package.json`) zeigen
sie an. Setzen: `python scripts/set-version.py X.Y.Z` schreibt auch `pyproject.toml`,
`packages/ris_core/pyproject.toml`, `apps/desktop/package.json`, `packages/core/package.json`
(TypeScript-Kern, Phase K) und `uv.lock`.
`tests/test_version.py` schlägt bei jeder Abweichung an und prüft, dass `CHANGELOG.md` die
Version enthält.

**Ablauf:** `CHANGELOG.md` ergänzen (`[Unveröffentlicht]` → `[X.Y.Z] – Datum`), Version setzen,
Tests, Commit, Tag `vX.Y.Z` pushen. Der Workflow `.github/workflows/release.yml` prüft Tag = Version,
läuft Python-/Desktop-Tests und Typprüfung, baut das Web-Bundle samt `drittlizenzen`
(THIRD_PARTY_NOTICES) und hängt `lexnav-web-vX.Y.Z.tar.gz`, `CHANGELOG.md`, `drittlizenzen` und
`SHA256SUMS` als Artefakt an den Lauf. Er braucht keine Secrets, signiert und veröffentlicht nichts.

**Noch offen (nicht abgehakt):** Signieren/Notarisieren (Zertifikate), Desktop-Installer,
Bridge-Binary, Veröffentlichung, Produktions-Rollout bei Tag.

## Prüfung ohne Tag

- Syntax: `uvx --from actionlint-py actionlint .github/workflows/release.yml` (actionlint 1.7.12, ohne Befund).
- Trockenlauf der Schritte lokal mit `GITHUB_REF_NAME=v0.3.1`: Tag-Prüfung, `pnpm build:web`
  (erzeugt `drittlizenzen`), `tar` und `sha256sum` wie im Workflow.
- Der echte Lauf auf GitHub entsteht erst mit einem `v*`-Tag und wurde noch nicht ausgelöst.
