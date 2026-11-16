# Handoff: tui-eurlex

Branch `tui-eurlex` · vps (headless) · 2026-11-16 · Auftrag: `.handoff/tui-eurlex-brief.md`
im Hauptcheckout (`~/projects/ris-navigator/.handoff/`), inkl. Zusatz 6 (Theme) und 7 (Jev).

## Fertig (je ein Commit, alles gepusht)

| Commit | Inhalt |
|---|---|
| f46b83d | Overlays: gemeinsamer Rahmen, Quick-Search-Overlay (`/`, `Strg+K`) mit Live-„verstanden als“ + Typ-Badge, Verlauf, Spinner, Timeout/Fehler im Overlay; Results/Highlights mit Filter + Vorschau; Projekte mit Zähler, Löschen per 2× Entf; einzeiliger Header; **Bugfix:** `Strg+P` öffnete die Textual-Command-Palette |
| f8132af | Findok: UFS-/BMF-GZ, Cursor auf Rz, Richtlinien-Treffer → Sitzung, Einzeldokumente aus Griffband/Markierungen wieder öffnbar |
| 4e31f43 | Regierungsvorlagen: „Überblick“ (Schwerpunkte, Stand, Verfahren, betroffene Gesetze), Dokumente per n/p, `r` → betroffene Gesetze (flexionstolerant) / BGBl, § → Judikatur |
| d748574 | EU-Recht (`ris_core/eurlex.py`): alle Typen per Quick Search, Cellar-SPARQL + Cellar-Volltext (EUR-Lex nur Rückfall), Artikel-Sitzungen auf neuester konsolidierter Fassung, Verträge je Artikel, EuGH/EuG + Schlussanträge, `r` → Fassungen + EuGH-Rspr.; **Bugfix:** Kodex-Spalte bei 80 Spalten doppelt umbrochen |
| 9394c10 | Zusatz 6: Light/Dark-Theme (auto/`Strg+T`/F2-Palette/Env, gespeichert), Kontrast-Tests |
| 75c1b3c | README-Tabelle, Hilfe, DESIGN |
| 3043aa7, 9c19be7 | Zusatz 7: Jev (TypeSafe) statt Claude als Fallback, Live-Eval + Tuning |

Tests: `uv run pytest -q` → **139 passed** (offline, inkl. Textual-Pilot bei 80×24/100×30/120×36/160×48).
Netz-Smoke-Tests: `uv run pytest -q -m network` → **10 passed** (RIS-unabhängig: Findok, Parlament, Cellar).

## Bugfixes nach Mac-Test (2026-11-16)

| Commit | Bug | Fix |
|---|---|---|
| 4cd5b6b | § 24 EStG / §§ 11, 12 KStG: `int("0.5")` | `@ebene` als gerundete Zahl, nie Crash; Fixtures aus echtem RIS-XML |
| 6071c0f | Toast-Flut beim Scrollen | fehlerhafter § = Platzhalter im Text (`o` → Browser), 1 Toast je Fehler/Gesetz, kein Endlos-Nachladen |
| ede25fc | `27 estg` → aufgehobenes EStG 1972, leerer Reader | Kürzel ohne Jahr → das eine geltende BG; aufgehobene/VO unten + markiert; 0 Bestimmungen → zurück zur Auswahl; Wahl erst nach Erfolg gecacht; `11 kstg 1988` |

**Am Mac nachtesten:** `27 estg`, `24 estg`, `11 kstg`, `12 kstg 1988` (blättern, keine Toast-Flut).
Achtung: Wer vorher EStG 1972 gewählt hat, hat das evtl. im Store gecacht. Einmal löschen mit
`sqlite3 ~/.local/share/ris-navigator/ris.db "delete from laws where gesetzesnummer='10004110'"`.

Tests jetzt: 153 offline, 16 Netz (`-m network`).

## Jev – Live-Eval (vps, jev-1.14.0, `tests/jev_eval.jsonl`, 56 Anfragen)

```
richtiges Gesetz an erster Stelle 42/45 · top-1 (Art+Gesetz+§) 21/56 · in Vorschlägen 22/56
direkt geöffnet 10 (7 exakt, 3 vertretbar: Findok-/EuGH-/OGH-Suche statt Norm)
Routen open 10 · list 44 · fulltext 2 · Latenz p50 172 ms · p95 244 ms · max 255 ms
(vor dem Tuning: Gesetz 31/45, top-1 17/56)
```
top-1 ist niedrig, weil die meisten Soll-Antworten einen § ohne Zahl in der Eingabe haben
(„notwehr“ → § 3 StGB). Jev wählt § nur aus Zahlen, die in der Eingabe stehen (kein Erfinden);
ohne Zahl bietet die App das richtige Gesetz + Volltext an.

## Nächste Schritte (in dieser Reihenfolge)

1. **Am Mac im echten Terminal prüfen** (auf der vps nicht möglich, nur headless/SVG-Text geprüft):
   - `uv sync --extra jev && uv run ris-tui` bei 80×24 und breit: Overlays (Rahmen, Farben,
     Fokus, Esc), Reader Kodex/RIS, Griffband-Farben, Markierungsfarben 1–4.
   - Theme: Auto-Erkennung per OSC 11 in iTerm/Terminal.app/Ghostty (hell + dunkel), `Strg+T`,
     `F2` → „Darstellung …“, Neustart merkt Wahl, `RIS_NAVIGATOR_THEME=light`.
   - `o` (Browser öffnen) für RIS/Findok/Parlament/EUR-Lex-Links.
   - EUR-Lex-Rückfall: vom Mac (Heim-IP) liefert `eur-lex.europa.eu/legal-content/…` evtl. HTML,
     von der vps immer `202` + `x-amzn-waf-action: challenge`; Cellar funktioniert überall.
2. Jev: §-Auswahl ohne Zahl – zweite Anfrage, sobald das Gesetz feststeht: Choice über die
   §-Überschriften des Gesetzes (nur aus dem Cache `toc.heading`, RIS-Metadaten haben keine
   Überschriften; bei > 255 erst Noul-Vorfilter wie im Cookbook „Infinite cardinality choice“).
   Danach Eval erneut: `source ~/.config/typesafe.env && uv run python scripts/eval_jev.py --no-cache`.
3. Optional: Jev-Choice-Reihenfolge prüfen (Doku: leichte Bevorzugung der ersten Option –
   Kandidaten sind nach Vorfilter-Score sortiert).

## Bekannt / nicht verifiziert

- `vibe handover` brach in diesem Repo bei `git add -A -- . ':(exclude,glob).venv' …` ab
  („paths are ignored“, exit 1 unter `set -e`). Commit/Note/Push/PR wurden deshalb von Hand
  gemacht. Fix gehört in `~/.local/bin/vibe` (z. B. Exclude-Pathspecs nur für nicht ignorierte
  Pfade, oder `git add` mit `|| true` und danach `git diff --cached` prüfen).
- Jev-Key liegt nur in `~/.config/typesafe.env` (nie im Repo/Log). Ohne Key: Volltext wie früher,
  Status zeigt „KI-Fallback aus (TYPESAFE_API_KEY nicht gesetzt)“. Claude-Fallback weiter per
  `RIS_NAVIGATOR_AI=claude` (`--extra ai`), nicht neu getestet.
- `uv sync` ohne `--extra jev` entfernt das SDK wieder (Tests brauchen es nicht).
- Command Palette liegt jetzt auf `F2` (`Strg+P` = Projekte).

## Wieder einsteigen

```bash
vibe resume tui-eurlex          # oder: cd ~/projects/ris-navigator.worktrees/tui-eurlex
uv sync --extra jev
uv run pytest -q && uv run pytest -q -m network
source ~/.config/typesafe.env && uv run python scripts/eval_jev.py --no-cache
uv run ris-tui
```
