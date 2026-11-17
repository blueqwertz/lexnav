# Handoff: tui-fassungsvergleich

Branch `tui-fassungsvergleich` (von `main` 84d5813) · Worktree `~/projects/ris-navigator.worktrees/tui-fassungsvergleich`
· vps (headless) · 2026-11-18 · Auftrag: `~/projects/ris-navigator/.handoff/tui-fassungsvergleich-brief.md`.
PR #4 gegen `main` offen – **nicht** gemergt; die Mac-Session testet im echten Terminal und merged.

## Fertig

| Commit | Inhalt |
|---|---|
| 3d8147d | Kern: `history.align_blocks` (unveränderte Absätze exakt, geänderte per reihenfolgetreuer DP nach Wort-Ähnlichkeit ≥ 0,3, Rest entfernt/neu), `side_by_side`, `side_documents` (zwei gleich lange Blocklisten, Stil `gap`); `norm_diff {side: true}` → `side = {doc, left, marks}`; `doc_search` auf dem Vergleich sucht auch links (`side: old|new`); Setting `compare_layout` in `hello`; Bridge **0.3.0** (Protokoll bleibt 1, nur Zusätze). Echte Fixtures `tests/fixtures/compare` (§ 1 MRG, § 107 StGB, § 879 ABGB) + Aufzeichnungen für Go, `scripts/dump_compare_fixtures.py` |
| 29a1ea8 | TUI: `c` in einer Fassung = Vergleich mit der geltenden (nochmal `c` = zurück; geltende → nur Hinweis „Geltende Fassung – nichts zu vergleichen“), `s` = side-by-side ↔ Markup (gemerkt), gilt auch für `d` und den Watchlist-Diff; `<` `>` blättern im Vergleich; Kopfzeile „Fassung 01.03.1991 ↔ geltend · +283 −23 · side-by-side“; < 100 Spalten → Markup + Hinweis (auch beim Resize); side-by-side blendet TOC (< 160) und Zusammenfassung aus, Griffband schmal (< 140); Strg+F über beide Seiten (Liste „links ·“/„rechts ·“); Markieren im Vergleich gesperrt; Fassungen aus `r` kennen jetzt die ganze Liste (vorher ging dort weder `<` `>` noch ein Vergleich); `c` in `r`-Fassungsliste und `f`-Liste = Vergleich |
| (docs) | README (Tasten + Abschnitt Fassungsvergleich), DESIGN (Ausrichtung), TUI-PARITY, Hilfe `?`, F2-Befehle; Netz-Test § 1 MRG |

### Entscheidungen

- **Tasten:** `c` war im Text „Auswahl kopieren“ (ohne Auswahl: Absatz). In Fassung/Vergleich/Diff
  ist `c` **ohne Auswahl** jetzt der Vergleich; mit Auswahl (`v` …) kopiert `c` weiter. Außerhalb von
  Fassungen unverändert. `s` (sonst Zusammenfassung, nur Entscheidungen) schaltet in Fassungsansichten
  das Layout. `Tab` blieb Fokuswechsel.
- **Suche im side-by-side:** beide Seiten (links = ältere Fassung, damit auch gestrichener Text
  gefunden wird). Cursor/Auswahl/Kopieren nur rechts; ein linker Treffer setzt den Cursor auf den
  Zeilenanfang derselben Zeile und hebt links hervor. Nach `s` beginnt die Suche neu (anderes Dokument).
- **Künftige Fassung** vs. geltende: links geltende, rechts künftige (zeitliche Reihenfolge).
- **Zähler** in beiden Ansichten aus dem Wort-Diff (`diff_docs`), damit sie übereinstimmen.
- Ältere Bridge ohne `side` → nur Markup, `s` sagt „braucht eine neuere Bridge (uv sync)“.

## Tests (vps)

- `uv run pytest -q` → **205 passed** · `uv run pytest -q -m network -k "side_by_side or estg_33"` → 2 passed (echtes RIS)
- `cd apps/tui && go vet ./... && go test ./...` → grün; neu: `TestCompareSideBySideAndMarkup`,
  `TestCompareRememberedLayoutAndStepping`, `TestCompareOnlyVersionNothingToCompare`,
  `TestCompareNarrowTerminalFallsBackToMarkup`, `TestCompareFindBothSides`,
  `TestDiffWithoutSideRowsStaysMarkup`, teatest `TestTeaCompareToggle`; Goldens
  `testdata/compare-{side-120x36,markup-120x36,narrow-90x30,side-130x34}.golden`
- Headless in tmux (120×36, 90×30) mit echter Bridge + RIS durchgespielt: `1 mrg` → `r` → Fassungen
  aufklappen → älteste → `c` (side-by-side, Z 1a nur rechts, „Heims“ links rot durchgestrichen /
  „Flughafenbetriebs-,“ rechts grün unterstrichen – per ANSI-Codes geprüft) → `s`/`s` → `>`×4 bis zur
  geltenden (Hinweis) → `c` (Hinweis) → `<` `c` → Strg+F `Flughafen` (2 Treffer, links + rechts) →
  Resize 90 (Markup + Hinweis) / 120 (wieder side-by-side) → Esc (zurück zum §); `107 stgb` → `d`
  (side-by-side) → `f` → älteste → `c` (Abs. 4 links, „Anm.: aufgehoben“ rechts).
  **Kein Test im echten Terminal** – Farben/Maus/Lesbarkeit nicht gesehen.

## Am Mac prüfen

```bash
cd ~/projects/ris-navigator && git fetch && git switch tui-fassungsvergleich   # bzw. eigener Worktree
uv sync && cd apps/tui && go build -o ris ./cmd/ris && go test ./... && ./ris
```

- [ ] `1 mrg` → `r` → „Fassungen dieses §“ Enter → älteste Fassung (01.03.1991) Enter → `c`:
      zwei Spalten mit Titeln, Absätze auf gleicher Höhe, links rot durchgestrichen, rechts grün
      unterstrichen – **hell und dunkel** lesbar (Strg+T)
- [ ] `s` → Markup (ein Text), `s` → side-by-side; App neu starten → Vergleich öffnet im zuletzt gewählten Modus
- [ ] `>`/`<` im Vergleich: Kopfzeile „Fassung … ↔ geltend · +x −y · …“ wechselt; bei der geltenden: Fassung allein + Hinweis
- [ ] `879 abgb` → `f` → Enter (einzige, geltende Fassung) → `c` → nur Hinweis „Geltende Fassung – nichts zu vergleichen“
- [ ] Fenster schmaler als 100 Spalten ziehen → Markup + Hinweis; breiter → side-by-side
- [ ] Strg+F im side-by-side: `Wohnungen in einem Wohnhaus` (nur links/alt), `karitativ` (nur rechts), `n`/`p`
- [ ] Maus im side-by-side: Klick rechts setzt Cursor; Klick links → Zeilenanfang rechts; Rad scrollt beide
- [ ] `v` … `c` kopiert im Vergleich die rechte Seite (OSC 52)
- [ ] `33 estg` → `d` → `s` (Diff zur vorigen auch side-by-side); Watchlist-Diff (Strg+W → Enter) → `s`
- [ ] Sehr breites Terminal (≥ 160): Inhaltsverzeichnis/Gliederung bleibt neben den zwei Spalten

## Bekannt / offen

- Linker Klick setzt den Cursor nur auf den Zeilenanfang der rechten Zeile (rechts ist der Cursor-Text).
- Ausrichtung ist heuristisch: stark umgeschriebene Absätze (< 30 % Wortähnlichkeit) erscheinen als
  „entfernt“ + „neu“ in getrennten Zeilen (z. B. § 107 Abs. 4 StGB ↔ „Anm.: aufgehoben“) – gewollt.
- Diff-Zähler zählen Wort-Token (wie bisher).
- `vibe handover` nicht benutzt (bekannter Pathspec-Bug); Commit/Push/PR von Hand.

## Nächster Schritt

Mac-Checkliste oben, dann PR mergen. Fixtures neu (Netz): `uv run python scripts/dump_compare_fixtures.py`,
danach `REGEN=1 uv run pytest tests/test_compare.py` und `cd apps/tui && go test ./internal/ui -run Compare -regen`
(nur nach bewusster Änderung).

## Wieder einsteigen

```bash
cd ~/projects/ris-navigator.worktrees/tui-fassungsvergleich
export PATH=$PATH:/usr/local/go/bin:~/go/bin
uv sync && uv run pytest -q
cd apps/tui && go vet ./... && go test ./...
go build -o ris ./cmd/ris && RIS_NAVIGATOR_AI=off ./ris    # 1 mrg → r → Fassungen → älteste → c
```
