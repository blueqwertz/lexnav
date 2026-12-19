# Release

**Version:** Quelle ist `packages/ris_core/src/ris_core/_version.py`. Der Kern und die Bridge
lesen sie von dort; `/health` und die Desktop-App (`app.getVersion()` aus `package.json`) zeigen
sie an. Setzen: `python scripts/set-version.py X.Y.Z` schreibt auch `pyproject.toml`,
`packages/ris_core/pyproject.toml`, `apps/desktop/package.json`, `packages/core/package.json`
(TypeScript-Kern, Phase K) und `uv.lock`.
`tests/test_version.py` schlägt bei jeder Abweichung an und prüft, dass `CHANGELOG.md` die
Version enthält.

**Ablauf:** `CHANGELOG.md` ergänzen (`[Unreleased]` → `[X.Y.Z] – Datum`), Version setzen,
Tests, Commit, Tag `vX.Y.Z` pushen. Der Workflow `.github/workflows/release.yml` prüft Tag = Version,
läuft Python-/Desktop-Tests und Typprüfung, baut das Web-Bundle samt `drittlizenzen`
(THIRD_PARTY_NOTICES) und hängt `lexnav-web-vX.Y.Z.tar.gz`, `CHANGELOG.md`, `drittlizenzen` und
`SHA256SUMS` als Artefakt an den Lauf. Er braucht keine Secrets, signiert und veröffentlicht nichts.

## Desktop-Release auf GitHub

Auf einem Apple-Silicon-Mac aus dem Release-Commit bauen. Die Abhängigkeiten wie in der
[README](../README.md#run-the-desktop-app) installieren, dann in `apps/desktop`
`pnpm dist --mac --arm64 --publish never` ausführen. Die DMG- und ZIP-Dateien liegen in
`apps/desktop/dist/`.

Das ZIP entpacken, das DMG einbinden und jeweils die Version und den Start der App prüfen.
Nach erfolgreichem Tag-Workflow einen GitHub-Release für den bestehenden Tag erstellen und
beide Dateien mit eindeutigen Namen samt Version und `mac-arm64` anhängen. Die Desktop-App
ist ad hoc signiert. Developer-ID-Signierung und Apple-Notarisierung stehen noch aus.
`latest-mac.yml` und die `.blockmap`-Dateien ebenfalls anhängen; die Mac-App braucht sie heute
nicht, ein späterer signierter Updater aber schon.

Der Tag-Workflow baut auch die Windows-x64-EXEs und prüft den Start nach der Installation
sowie den Start der portablen App. Alle Dateien aus dem Workflow-Artefakt
`lexnav-windows-vX.Y.Z` (Setup, Portable, `latest.yml`, Setup-`.blockmap`) herunterladen und
mit unveränderten Namen zum selben GitHub-Release hinzufügen. Den Release erst veröffentlichen,
wenn `latest.yml` dabei ist, sonst melden installierte Windows-Apps einen Fehler bei der
manuellen Prüfung.

## Updates in der Desktop-App

`apps/desktop/src/main/updater.ts` prüft beim Start (nach 20 s), dann alle 6 Stunden und auf
„Nach Updates suchen …“. Der Schalter in den Einstellungen steht in `desktop-state.json` im
userData-Ordner; `LEXNAV_UPDATES=0` schaltet die Prüfung ganz ab.

- **Windows-Setup:** electron-updater liest `latest.yml` aus dem neuesten Release, lädt das
  Setup im Hintergrund (SHA-512 geprüft) und installiert es beim Beenden oder per
  „Jetzt neu starten“. Kein Code-Signing nötig.
- **macOS, Windows portabel, Linux:** nur Hinweis mit Link zur Release-Seite, über
  `api.github.com/repos/blueqwertz/lexnav/releases/latest`. Squirrel.Mac installiert nur
  Updates mit Developer-ID-Signatur; nach der Notarisierung kann macOS auf `install` wechseln.
- Entwürfe und Pre-Releases werden nie angeboten. Lokal baut
`pnpm dist --win --x64 --publish never` beide Varianten aus `apps/desktop` auf Windows.

## Prüfung ohne Tag

- Syntax: `uvx --from actionlint-py actionlint .github/workflows/release.yml` (actionlint 1.7.12, ohne Befund).
- Trockenlauf der Schritte lokal mit `GITHUB_REF_NAME=v0.3.1`: Tag-Prüfung, `pnpm build:web`
  (erzeugt `drittlizenzen`), `tar` und `sha256sum` wie im Workflow.
