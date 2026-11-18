# Handoff: tui-split

Branch `tui-split` (von `main` 5bf0e5a) · Worktree `~/projects/ris-navigator.worktrees/tui-split`
· vps (headless) · 2026-11-18 · Auftrag: `~/projects/ris-navigator/.handoff/tui-split-brief.md`
(im Hauptcheckout). PR gegen `main` offen – **nicht** gemergt; die Mac-Session testet im echten
Terminal und merged.

## Fertig

| Commit | Inhalt |
|---|---|
| b778ee6 | Bridge: **Bugfix** – `session_search` legte jeden durchsuchten § in den Dok-Cache (600); nach Strg+F im ABGB (1380 §§) war der § am Bildschirm verdrängt → `r` „Keine Verweise“, Fassungen/Markieren scheiterten (auch auf `main`, unabhängig vom Split; beim Headless-Test gefunden). `hello` liefert Setting `split`, `mode`/`col_width` entfallen. Bridge 0.3.1 |
| 0fd8b36 | TUI: Kodex-Ansicht komplett raus; `t` = Split-Ansicht; `pane`-Refactor; Wiederherstellung beim Neustart; Tests + Goldens |
| 6176901 | README (Tasten + Abschnitt „Split-Ansicht“), DESIGN (Abschnitt „Split-Ansicht“), TUI-PARITY |
| (folgt) | **Änderung vom User:** TOC im Split doch zulassen – je Seite eigenes TOC links neben dem Text, folgt dem Cursor dieser Seite; nur wenn der Text ≥ 60 Spalten behält, sonst automatisch aus (Breiterziehen → wieder da); Goldens beider Fälle; Doku/Brief angepasst |

### Umsetzung / Entscheidungen

- **Kodex entfernt:** `Reader.Mode/ColWidth/NCols/ToggleMode/ChangeWidth` weg, `[` `]` weg,
  Status nur „S. x/y“, Mausrad immer 3 Zeilen. `mode=kodex` in alten Settings wird still ignoriert
  (nicht gelöscht). `ris_width` wird noch gelesen (≥ 40), aber nicht mehr geschrieben.
  `q` schreibt nur noch `split` (und nur, wenn der Split je benutzt wurde).
- **Architektur:** aller Dokument-Zustand in `pane` (`internal/ui/split.go`), `App` bettet die
  fokussierte `*pane` ein → alle Features arbeiten unverändert auf der aktiven Seite.
  `resultMsg`/`streamMsg` tragen die `pane`, die gefragt hat; `App.inPane` führt die Antwort mit
  dieser Seite aus (Antwort für geschlossene Seite läuft ins Leere; öffnet sie ein Overlay, behält
  die Seite den Fokus).
- **Tasten:** `t` öffnet/schließt (Fokus nach dem Öffnen: neue **rechte** Seite; nach dem
  Schließen bleibt die aktive Seite). `Tab`/`Shift+Tab` wechselt die Seite (Tab war Fokus
  Griffband→TOC→Text – im Split gibt es beides nicht, also frei). **Esc schließt den Split
  nicht** (Esc hebt Auswahl/Treffer auf bzw. geht aus der Fassung zum § – zu leicht versehentlich).
  Strg+F-Leiste offen + Tab → Leiste schließt (Suche bleibt für Strg+F dieser Seite), Seite wechselt.
  `Strg+B` im Split → nur Hinweis. F2: „Split-Ansicht ein/aus“, „Split: andere Seite“.
- **Anzeige:** je Seite eine Titelzeile (aktive: Akzentfarbe + `▶`, Dokument – Überschrift,
  Badge Fassung/Vergleich, „Treffer x/y“, „S. x/y“), Kopfzeile „Split · links/rechts“ + Dokument der
  aktiven Seite, Fußzeile „Tab andere Seite · t Split zu …“. Kein Griffband, keine Zusammenfassung.
- **TOC im Split (Änderung vom User, nach dem ersten Stand):** je Seite eigenes TOC/Gliederung links
  neben dem Text (`splitTOCW`: 30 Spalten, sonst 24), nur wenn der Text daneben ≥ 60 Spalten behält
  → ab 175 Spalten Terminalbreite (24er TOC), ab 187 das 30er; darunter automatisch ausgeblendet,
  beim Breiterziehen wieder da (rein aus der Breite berechnet, kein Zustand). Folgt dem Cursor seiner
  Seite; Mausklick springt in dieser Seite (und fokussiert sie), Rad scrollt das TOC. `Strg+B` blendet
  im Split beide aus/ein (zu schmal → Hinweis „erst ab 175 Spalten“). Kein Tastaturfokus aufs TOC
  im Split (Tab = Seitenwechsel).
- **Vergleich:** `compareLayout` prüft die Breite der eigenen Seite (`cmpWidth`) → im Split
  Markup + Toast „Split-Ansicht: zu schmal für side-by-side – Markup“; ab 201 Spalten bleibt
  side-by-side. Nach dem Schließen wieder side-by-side.
- **Klon beim Öffnen:** eigene Parts/Cursor/Scroll, Dokumente geteilt (Markierungen erscheinen auf
  beiden Seiten; `setMarks`/`dropMark` laufen über alle Seiten, nachgeladenes TOC gilt für alle
  Seiten mit derselben Sitzung). Strg+F-Suche, Auswahl, Ladezustand werden nicht geklont.
- **Neustart:** Setting `split` = `{"focus":0|1,"panes":[{"law":…,"doc_id":…}|{"hit":…}|{}]}`,
  geschrieben bei `t` und `q`. RIS-Gesetz → `session_open` mit `focus_doc`; Fassung/Vergleich →
  der § im Gesetz; Findok/RV/EU-Sitzung → Hit des Dokuments unter dem Cursor; Einzeldokument → Hit.
  Mit wiederhergestelltem Split öffnet beim Start **keine** Quick Search.
- **Unter 60 Spalten** öffnet der Split nicht (Toast); wird das Fenster danach kleiner, bleibt er
  offen und passt (getestet bis 45).
- Nebenbei: `Reader.SetSize` hält die erste sichtbare Textstelle (vorher sprang die Ansicht beim
  Schmalerwerden nach oben, weil `Top` ein Zeilenindex ist).

## Tests (vps)

- `uv run pytest -q` → **207 passed** (neu: `test_search_law_keeps_open_documents_cached`,
  `test_hello_lists_split_setting_not_kodex`)
- `cd apps/tui && go vet ./... && go test ./...` → grün, auch `-race -count=3`. Neu in
  `split_test.go`: `TestSplitOpenCloseNoTOC`, `TestSplitIndependentNavigationAndSearch`,
  `TestSplitAnswerGoesToAskingSide`, `TestSplitCompareFallsBackToMarkup`, `TestSplitNarrowTerminal`,
  `TestSplitRestoredAfterRestart`, `TestSplitTOCPerSide` (Goldens `split-toc-180x40` mit TOC,
  `split-notoc-160x40` ohne), teatest `TestTeaSplit`; `TestTOCFollowsCursor` läuft jetzt
  „single“ + „split“ statt „kodex“ + „ris“. Goldens `split-80x24`, `split-120x36` neu,
  `reader-ris-*` gelöscht, übrige neu geschrieben (Kodex weg, Status „S. x/y“).
  `TestTeaSearchReaderOverlayTheme` war nach dem Wegfall des Kodex-Speicherns flaky (Quit vor dem
  Theme-Save) – Test wartet jetzt auf den Save.
- **Headless in tmux mit echter Bridge + RIS** (120×36, 80×24, Kopie der DB in der Scratchpad):
  `879 abgb` → `t` → `n` rechts (§ 879a), Tab, `/1 mrg` links (rechts bleibt § 879a);
  Strg+F in einer Seite; `r` (Overlay „Verweise · § 1 MRG“) → Fassungen → älteste → `c` in der
  rechten Hälfte = Markup (ANSI-Durchstreichung vorhanden) → `t` = side-by-side mit Griffband;
  Resize 80×24 im Split; `q` → Neustart stellt den Split wieder her (ohne Quick Search);
  180×36: zwei TOCs (`ABGB · 1380`), rechts `n` `n` → rechtes TOC folgt, Resize 150 → TOCs weg,
  180 → wieder da.
  **Kein Test im echten Terminal** – Farben, Maus, Clipboard nicht gesehen.

## Am Mac prüfen

```bash
cd ~/projects/ris-navigator && git fetch && git switch tui-split   # bzw. eigener Worktree
uv sync && cd apps/tui && go build -o ris ./cmd/ris && go test ./... && ./ris
```

- [ ] Breites Fenster (≥ 175 Spalten): `879 abgb` → `t` → je Seite ein Inhaltsverzeichnis, markierte
      Zeile folgt dem Cursor der Seite (`n` rechts → nur rechtes TOC wandert); Klick ins linke TOC →
      links springt; Fenster schmaler ziehen → TOCs verschwinden, breiter → wieder da; `Strg+B`
- [ ] `879 abgb` → `t` (bei 120 Spalten): zwei Hälften, dünner Trenner, kein TOC/Griffband; rechte Titelzeile
      hervorgehoben (`▶`, Akzentfarbe) – **hell und dunkel** (Strg+T) gut erkennbar? Kopfzeile
      „Split · rechts“
- [ ] `Tab` wechselt (Titelzeile + Kopfzeile + Cursor wandern mit); Cursor nur in der aktiven Seite
- [ ] Unabhängig: rechts `n`/`p`/Leertaste/`G`, links `/` anderes Gesetz (`1 mrg`); rechts bleibt
- [ ] Strg+F links `sitten` → Treffer nur links, „Treffer x/y“ in der linken Titelzeile; `Tab` →
      Leiste zu, rechts `n` = nächster §; zurück links Strg+F → letzte Suche wieder da
- [ ] `r`, `f`, `J`, `D`, `W`, `y`, `v`…`c`, `1`–`4` in jeder Seite (Overlays über der ganzen Breite,
      wirken auf die aktive Seite); Markierung auf demselben § erscheint in beiden Seiten
- [ ] Maus: Klick in die andere Seite fokussiert + setzt Cursor; Ziehen markiert; Rad scrollt die
      Seite unter dem Zeiger ohne Fokuswechsel; Klick auf „⌕ Suche“
- [ ] `1 mrg` → `r` → Fassungen → älteste → `c` in einer Hälfte → Markup + Hinweis; `t` → side-by-side;
      sehr breites Fenster (≥ 201) → side-by-side in beiden Hälften
- [ ] `t` schließt: aktive Seite bleibt, TOC/Griffband/Zusammenfassung wie vorher (Entscheidung mit
      Zusammenfassung, z. B. `4 Ob 144/24s`, vor und nach dem Split)
- [ ] `q` im Split, neu starten → Split mit beiden Dokumenten + Fokus wieder da, keine Quick Search;
      `t` schließen, `q`, neu starten → normaler Start mit Quick Search
- [ ] Fenster unter 60 Spalten → `t` Hinweis; im Split Fenster verkleinern/vergrößern
- [ ] Alte DB mit `mode=kodex` → startet ohne Meldung in der normalen Ansicht
- [ ] Bridge-Fix: `879 abgb` → Strg+F `sitten` bis „im ganzen Gesetz (1380 Bestimmungen)“ → Esc →
      `r` zeigt „Verweise · § 879 ABGB“ (vorher „Keine Verweise“)

## Bekannt / offen

- Esc schließt den Split bewusst nicht (s. o.); falls gewünscht, leicht nachzurüsten in `readerKey`
  „esc“ (nur wenn nichts anderes zu tun ist).
- Strg+F-Leiste und Overlays nehmen die ganze Breite ein (nicht nur die aktive Hälfte).
- Im Split hat das Griffband keinen Platz – `Alt+1…9` öffnet trotzdem in der aktiven Seite.
- Wiederherstellung öffnet Fassungen/Vergleiche/D-Stichtag als geltenden § im Gesetz; leere Seite
  bleibt leer.
- Im `r`-Fassungsliste mit > 6 Einträgen landet `c` im Filterfeld statt Vergleich (bestehendes
  Verhalten der Listen, nicht angefasst; Enter auf der Fassung → `c` geht).
- `vibe handover` nicht benutzt (bekannter Pathspec-Bug); Commit/Push/PR von Hand.

## Nächster Schritt

Mac-Checkliste oben, dann PR mergen.

## Wieder einsteigen

```bash
cd ~/projects/ris-navigator.worktrees/tui-split
export PATH=$PATH:/usr/local/go/bin:~/go/bin
uv sync && uv run pytest -q
cd apps/tui && go vet ./... && go test ./...
go test ./internal/ui -run 'Golden|Compare' -regen   # Goldens neu (nur nach bewusster UI-Änderung)
go build -o ris ./cmd/ris && RIS_NAVIGATOR_AI=off ./ris    # 879 abgb → t → Tab …
```
