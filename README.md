# ris-navigator

Schneller Zugang zum österreichischen Rechtsinformationssystem (RIS, OGD-Schnittstelle v2.6)
am Laptop: Gesetze, Entscheidungen, BGBl, Regierungsvorlagen, Findok, EU-Recht.
Verfügbar als native macOS-App und als Terminal-App (TUI).
Design: [docs/DESIGN.md](docs/DESIGN.md).

## macOS-App

Einmalig mit `uv`, Python 3.13 und den Xcode Command Line Tools bauen:

```bash
./apps/macos/build-app.sh
open "apps/macos/.build/Quick RIS.app"
```

Die App lässt sich anschließend in den Programme-Ordner ziehen und im Finder öffnen.
Sie enthält ihre eigene Python-Laufzeit und benötigt weder das Projektverzeichnis noch
`uv`, Python oder die Terminal-App. Der lokale Build ist ad hoc signiert und für die
Architektur des Build-Macs bestimmt. Er setzt macOS 14 oder neuer voraus.

- `⌘K` fokussiert die Schnellsuche. Das Griffband bleibt links, daneben stehen Treffer und Inhaltsverzeichnis.
- Gesetze lassen sich am Stück lesen. Der Reader lädt die Bestimmungen beim Scrollen einzeln nach.
- `⌘F` sucht im offenen Gesetz oder im aktuellen Dokument. `⌘G` und `⇧⌘G` springen zwischen Treffern.
- `⌥⌘↑` und `⌥⌘↓` wechseln zur vorigen oder nächsten Bestimmung.
- Der Stern speichert das Dokument im aktiven Projekt. Über das Kontextmenü lässt sich ausgewählter Text markieren.
- Im Menü neben dem Stern kannst du die Fundstelle oder den Quelllink kopieren und das Original öffnen.

Die Option `./apps/macos/build-app.sh --ai` bündelt zusätzlich den optionalen Claude-Fallback.
Dieser nutzt `ANTHROPIC_API_KEY` und optional `RIS_NAVIGATOR_MODEL` aus der Startumgebung.

## Terminal-App starten

```bash
uv sync                 # oder: uv sync --extra ai   (KI-Fallback für Freitext)
uv run ris-tui
```

Daten (Cache, Markierungen, Projekte): `~/.local/share/ris-navigator/ris.db`
(anders: `RIS_NAVIGATOR_DB=/pfad/ris.db`).

## Quick Search (`/` oder `Strg+K`)

| Eingabe | öffnet |
|---|---|
| `533 abgb`, `§ 1295 ff ABGB`, `abgb 533`, `art 7 b-vg` | die Bestimmung, mitten im Gesetz – Nachbar-§§ werden im Hintergrund geladen |
| `abgb` | das Gesetz mit Inhaltsverzeichnis (bzw. dort, wo du zuletzt warst, via Griffband) |
| `4 Ob 8/25t`, `Ra 2020/01/0001`, `G 123/2020`, `W123 2234567-1`, `ECLI:AT:…` | die Entscheidung + KI-Zusammenfassung von shrinkwrap.legal |
| `RS0014510` | den Rechtssatz |
| `bgbl i 87/2015`, `BGBl. I Nr. 87/2015` | das Bundesgesetzblatt |
| `rv erbrechts-änderungsgesetz` | Regierungsvorlagen |
| `jud zu 879 abgb` | Judikatur (Rechtssätze + Entscheidungen) zur Norm, neueste zuerst |
| alles andere | KI übersetzt in eine präzise RIS-Anfrage (falls konfiguriert), sonst Volltext |

Die Regeln sind deterministisch und offline. Die KI (Claude, `RIS_NAVIGATOR_MODEL`,
Zugang über `ANTHROPIC_API_KEY`) liefert nur Suchparameter, nie selbst Treffer.

## Lesen, markieren, Projekte

`?` zeigt alle Tasten. Wichtigste:

- `Strg+F` – im offenen Gesetz suchen. Suchtext mit Enter abschicken, Treffer mit ↑/↓ wählen und mit Enter öffnen. Escape entfernt die temporäre Hervorhebung im Text.
- `Strg+G` – direkt zu einer Bestimmung springen, z. B. mit `1295`, `§ 5a` oder `Art. 7`.
- `Leertaste` / `Shift+Leertaste` – Seite vor/zurück · `n`/`p` – nächster/voriger §
- `t` – Kodex-Stil (schmale Spalten, seitenweise) ↔ RIS-Stil · `[` `]` – Spaltenbreite
- `v` + Cursor (oder Maus ziehen), dann `1`–`4` – Textmarker; `x` entfernt; `m` – Übersicht
- `Strg+P` – Projekte · `+` – Gesetz/Entscheidung ins Griffband · `Alt+1…9` – Register

Die Gesetzessuche prüft die Bestimmungen des offenen Gesetzes ab der aktuellen Leseposition und
zeigt Treffer während des Ladens. Bei einem großen Gesetz kann der erste Durchlauf länger dauern,
weil noch ungecachte Bestimmungen vom RIS geladen werden.

Markierungen hängen an Dokument **und** Text: nach einer Novelle (neue Dokumentnummer)
werden sie im neuen Text wiedergefunden.

## Struktur

```
packages/ris_core   RIS-Client, Quick-Search-Regeln, XML-Parser, SQLite-Store, shrinkwrap, KI
apps/tui            Textual-App (ris-tui)
apps/macos          SwiftUI/AppKit-App mit gebündeltem ris_core-Prozess
tests/              pytest
```
