# ris-navigator

Schneller Zugang zum österreichischen Rechtsinformationssystem (RIS, OGD-Schnittstelle v2.6)
am Laptop: Gesetze, Entscheidungen, BGBl, Regierungsvorlagen. Zuerst als Terminal-App (TUI),
eine grafische Oberfläche folgt auf demselben Kern. Design: [docs/DESIGN.md](docs/DESIGN.md).

## Start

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

- `Leertaste` / `Shift+Leertaste` – Seite vor/zurück · `n`/`p` – nächster/voriger §
- `t` – Kodex-Stil (schmale Spalten, seitenweise) ↔ RIS-Stil · `[` `]` – Spaltenbreite
- `v` + Cursor (oder Maus ziehen), dann `1`–`4` – Textmarker; `x` entfernt; `m` – Übersicht
- `Strg+P` – Projekte · `+` – Gesetz/Entscheidung ins Griffband · `Alt+1…9` – Register

Markierungen hängen an Dokument **und** Text: nach einer Novelle (neue Dokumentnummer)
werden sie im neuen Text wiedergefunden.

## Struktur

```
packages/ris_core   RIS-Client, Quick-Search-Regeln, XML-Parser, SQLite-Store, shrinkwrap, KI
apps/tui            Textual-App (ris-tui)
tests/              pytest
```
