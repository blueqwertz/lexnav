# Änderungsprotokoll

Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionen nach
[SemVer](https://semver.org/lang/de/). Die Versionsnummer steht in
`packages/ris_core/src/ris_core/_version.py`; `python scripts/set-version.py X.Y.Z` setzt sie überall.
Ablauf eines Releases: [docs/RELEASE.md](docs/RELEASE.md).

## [Unveröffentlicht]

### Hinzugefügt
- Versionsnummer an einer Stelle, Abgleichtest, Release-Workflow für Tags `v*` (nur Bauen und Prüfen).
- Positionierung (Entwurf) und 20 Demo-Screenshots per `pnpm screens`.
- Pro-Status am Konto mit 14-tägiger Testphase; Pro-Sperre für Findok/EU-Wege.
- Fünf Hilfeartikel (Entwurf) und Landingpage als lokaler Entwurf.

## [0.3.1] – 2026-11-28

### Hinzugefügt
- Web-App mit WebSocket-RPC, Konten und Passkeys; private Tailnet-Vorschau mit automatischer
  Auslieferung nach grüner CI, Backup/Restore, Ausfallalarm und inhaltsfreien Betriebslogs.
- Freiwillige Fehlerberichte, Kurzhilfe, Quellenstatus bei Störungen (Findok, EUR-Lex).
- Browser-Abnahmen: Störungen, Barrierefreiheit (axe) und Ladezeit, Wiederherstellung, Free/Pro.
- Drittlizenzen (`THIRD_PARTY_NOTICES`) und Quellenhinweise samt Haftungsausschluss.

### Geändert
- App heißt LexNav; neues Icon; Oberfläche auf shadcn/ui umgebaut.

## [0.3.0] – 2026-11-18

### Hinzugefügt
- Fassungsvergleich (nebeneinander und als Markup), Strg+F über das ganze Gesetz und je Dokumenttyp.
- Electron-Desktop-App mit gemeinsamem React-Renderer.
- TUI (Go/Bubble Tea) auf derselben Bridge: Schnellsuche mit Vorschau, Verlauf, Split-Ansicht.

## [0.2.0] – 2026-11-16

### Hinzugefügt
- Schnellsuche mit Jev (TypeSafe) als Ausweichlösung.
- Abfragen an Findok, EUR-Lex und Parlament neben dem RIS.

## [0.1.0] – 2026-11-15

### Hinzugefügt
- Kern `ris_core` (RIS-OGD-Client, Schnellsuche, SQLite-Speicher) und JSON-RPC-Bridge.
