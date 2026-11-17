# Handoff: tui-bubbletea

Branch `tui-bubbletea` · vps (headless) · 2026-11-17 · Auftrag: `~/projects/ris-navigator/.handoff/tui-bubbletea-brief.md`
(im Hauptcheckout). Enthält `tui-eurlex` (PR #1) und `mac-wip`. PR gegen `main` offen – **nicht** von der
vps gemergt; die Mac-Session testet im echten Terminal und merged.

## Fertig (je ein Commit, alles gepusht)

| Commit | Inhalt |
|---|---|
| e9cfbf7 | Merge `origin/mac-wip`: Kern (`highlights_add/_delete`, `norm_in_law`) zusammengeführt, macOS-App übernommen. Textual-Dateien auf tui-eurlex-Stand gelassen – die mac-wip-TUI-Features (Strg+F, Strg+G, einzeiliges TOC, schmale Layouts, Seitenanzeige, Multi-Span) wurden in der Go-App gebaut statt doppelt in Textual |
| (docs) | `docs/TUI-PARITY.md`: Paritäts-Checkliste (Textual + mac-wip + neu), laufend abgehakt |
| d12b913 | `ris_core/bridge.py` (`python -m ris_core.bridge`): JSON-RPC, Protokoll 1, Events, Cancel, `hello` mit Einheit `utf16`/`codepoint`; Swift-Ops unverändert, `apps/macos/Backend/bridge.py` ist nur noch Shim |
| f8f7583 | Go-App `apps/tui` (Bubble Tea v2 / Lip Gloss v2, Binary `ris`): Reader Kodex/RIS, Cursor, Markieren, Overlays, Griffband, Projekte, Strg+G/Strg+F, Zusammenfassung, Theme; **TOC-Sync-Bug gelöst** (Cursor bestimmt TOC-Zeile, Kopfzeile, zentrierten TOC-Scroll; lange Titel mit „…“) |
| 1fdadc9 | Fix: Zusammenfassung verdrängt TOC statt zu verschwinden (110 Spalten); gespeichertes Theme schlägt OSC-11; Tests aller Paritäts-Flows |
| ffa8759 | Kern: `history.py` – „geändert durch BGBl …“ je §, Historie aller Fassungen (BrKons ohne Fassungsfilter), Diff, Stichtag, Judikatur zum §, Watchlist; **Fix**: BGBl vor 2004 stürzte ab (BgblAlt) → jetzt aus `BgblPdf` (`1992_275_0`); BGBl → RV/AB |
| b1b3d37 | Go: `r` (BGBl + aufklappbare Fassungen), `f` Fassungen/`<` `>`/`d`/`c` Diff, `D` Stichtag, `J` Judikatur, `W`/`Strg+W` Watchlist, `y` Zitat |
| db3eff8 | README (Installation, Bridge, Tastentabelle), DESIGN (Frontend ↔ Bridge ↔ ris_core), `go 1.26` |
| 6307a07 | Textual-App entfernt (eigener Commit – `git revert 6307a07` holt sie zurück) |
| 7bf26a4 | **Strg+F im ganzen Gesetz**: §-/Artikel-/Anlage-Bezeichnungen (`879a`, `§879`, `Art. 7`), Überschriften (TOC + Teil/Hauptstück im Text), Text – lädt nicht geladene §§; Liste mit Typ + Kontext, Enter springt, `n`/`N` durch die Treffer, Esc beendet, Strg+F öffnet die letzte Suche wieder |
| 398d38d | Fix Mac-Bug 1: Judikatur sortierte Rechtssätze nach RIS-Änderungsdatum (4 Ob 12/63 als 2026-09-30) → Datum der Stammentscheidung, „zuletzt angewendet …“; Cache-Schlüssel `jud2:` |
| e72edb9 | Fix Mac-Bug 2: „– heute“ nur bei der geltenden Fassung, künftige „ab 01.01.2027 (künftig)“, geltende mit Ende „(geltend)“ |
| 63cde74 | Fix Mac-Bug 3: `d` ohne frühere Fassung → „Keine frühere Fassung im RIS – § 879 gilt in dieser Fassung seit 01.07.1992“; `d` im Text = Diff zur vorigen Fassung |

Tests (vps): `uv run pytest -q` → **165 passed** (offline) · `uv run pytest -q -m network` → 18 Netz-Tests,
die beiden neuen (Historie § 879 ABGB / BGBl 275/1992, § 33 EStG 76 Fassungen + Diff) **grün gegen echtes RIS** ·
`cd apps/tui && go test ./... && go vet ./...` → grün (Fake-Bridge-Flows, teatest-Programmschleife,
StPO-TOC-Sync-Szenario in Kodex+RIS, Golden-Screens 80×24/120×36, Layout 60×20…160×48, Kontraste,
Protokolltest gegen die echte Python-Bridge).

Zusätzlich headless in tmux (110×32, 120×34) mit echter Bridge + RIS durchgeklickt: 879 abgb, Strg+G 1295,
jud zu 879 abgb, 4 Ob 144/24s (Zusammenfassung), estr rz 102 (Cursor auf Rz), rv 958 xxvii + r,
33 estg → r → Fassungen aufklappen → d Diff, D 01.01.2015, J, W, Strg+W. **Das ersetzt keinen Test im
echten Terminal** – Farben/Maus/Clipboard wurden auf der vps nicht gesehen.

| 410d155 | Strg+F als angedockte Suchleiste: Enter → nächster Treffer hinter dem Cursor (Umlauf mit Hinweis), `n`/`p` (+ ↓/↑, Enter/Shift+Enter) blättern solange die Suche aktiv ist, sonst `n`/`p` = §; `W` in historischen Ansichten gesperrt |

| (frames) | Overlay-Rahmen: unterer Rand ohne Text, Tastenhinweise als gedimmte Zeile im Rahmen, Eingabefelder bis an den Rand; Zeichenbreiten ohne CJK-Doppelbreite |

## Mac-Test 2026-11-17 (echte Bridge, tmux 120×36)

OK: TOC-Sync, `r`/BGBl, Fassungen, Diff, `J`, `W`/`Strg+W`. Drei gemeldete Bugs sind behoben (Tabelle oben).

## Nicht verifiziert – bitte am Mac prüfen

```bash
git pull && uv sync --extra jev
cd apps/tui && go build -o ris ./cmd/ris && go test ./... && cd -
apps/tui/ris                         # bei 80×24 und breit, hell + dunkel
```

- [ ] **Neu – Strg+F-Leiste:** `879 abgb`, Cursor irgendwo in § 879 → Strg+F `sitten` Enter → springt zum nächsten Treffer *hinter* dem Cursor; `n`/↓/Enter und `p`/↑/Shift+Enter blättern (Zähler 3/17 in Leiste + Kopfzeile, TOC folgt), am Ende Hinweis + Umlauf; Fußzeile „n/p Treffer“; Esc → Cursor bleibt, Fußzeile „n/p §“, `n` = nächster §. Auch `879a`, `hauptstück`. Shift+Enter nur mit Kitty-Protokoll
- [ ] **Nachtest Bugs:** `J` auf § 879 ABGB (keine 1963er RS oben, Datum = Entscheidung), `33 estg` → `f` (künftige „ab 01.01.2027 (künftig)“, geltende „30.07.2026 – 31.12.2026 (geltend)“), `879 abgb` → `d` (Hinweis-Toast)
- [ ] **Nachtest Optik:** Strg+G „Springen · StPO“, Quick Search, F2, ?, Strg+P, m, Strg+F – unterer Rand durchgehend `╰───╯`, Hinweise gedimmt in der letzten Innenzeile, Eingabefeld-Hintergrund bis an den Rahmen
- [ ] Start: Quick Search offen, Statuszeile, Rahmen/Farben der Overlays, Esc in jedem Overlay
- [ ] TOC-Sync im StPO-Szenario: `238 stpo`, mit `j` in § 240 → Kopfzeile + markierte TOC-Zeile § 240, TOC mittig; ebenso Mausrad, `n`/`p`, Leertaste, Sprung aus der Suche
- [ ] Kodex mehrspaltig bei breitem Terminal (z. B. 200 Spalten), `t`, `[` `]`
- [ ] Theme: Auto-Erkennung (OSC 11) in iTerm/Terminal.app/Ghostty/Kitty hell + dunkel, `Strg+T`, F2 → Darstellung, Neustart merkt Wahl, `RIS_NAVIGATOR_THEME=light`
- [ ] Maus: Klick setzt Cursor, Ziehen markiert, Rad (Kodex: Seite, RIS: 3 Zeilen), Klick in TOC/Griffband/„⌕ Suche“
- [ ] Clipboard (OSC 52): `c` nach Auswahl, `y` Zitat – in iTerm ggf. „Allow clipboard access“ aktivieren; über SSH
- [ ] `Shift+Leertaste` (nur mit Kitty-Tastaturprotokoll; sonst `Bild↑`) · `Alt+1…9` (macOS: Option als Meta nötig)
- [ ] Diff-Farben hell/dunkel lesbar (rot durchgestrichen / grün unterstrichen): `33 estg` → `f` → `d`
- [ ] Markierungsfarben 1–4, Griffband-Register-Farben, Badges
- [ ] `o` öffnet den Browser (macOS `open`)
- [ ] Größenwechsel des Fensters während Overlay offen
- [ ] Watchlist über einen Neustart: `W` auf einem §, `q`, neu starten → keine Fehlermeldung; mit
      `sqlite3 ~/.local/share/ris-navigator/ris.db "update watch set seen_doc='X', checked=NULL"` eine Änderung
      simulieren → Start zeigt „● 1 geändert“, Strg+W → Enter → Diff
- [ ] macOS-App (`apps/macos`, auf der vps nicht baubar): `./apps/macos/build-app.sh` – Backend ist jetzt der
      Shim auf `ris_core.bridge`; Ops/Antworten sind kompatibel (nur zusätzliche Felder), Offsets UTF-16

## Bekannt / offen

- `vibe handover` bricht weiterhin am `git add`-Pathspec ab („paths are ignored: .pytest_cache, .venv“,
  Exit 1). Commit/Push/PR/Note von Hand gemacht. Fix gehört in `~/.local/bin/vibe`.
- Jev §-Auswahl ohne Zahl (offener Punkt aus tui-eurlex) nicht angefasst – der tui-eurlex-Agent/-Worktree
  wurde wie verlangt nicht berührt; auf `origin/tui-eurlex` gab es keine neuen Commits.
- Diff-Zähler zählen Wort-Token („+478 −14“ bei Tabellen-Umbauten wirkt groß, ist aber korrekt).
- Für Findok/EU gibt es keine „geändert durch“-Zeile (Daten fehlen); Fassungen/Stichtag/Watch nur Bundesrecht (RIS).
- BGBl vor 1945 (RGBl/StGBl/JGS) sind im RIS kein Dokument – die Verweiszeile zeigt sie, ohne Sprung.

## Nächster Schritt

1. Mac-Checkliste oben abarbeiten (neu: Strg+F, Nachtest der drei Bugs); Bugs im Branch `tui-bubbletea` fixen (oder neuer Worktree).
2. Danach PR „tui-bubbletea → main“ mergen (enthält PR #1 tui-eurlex und mac-wip; PR #1 kann dann zu).

## Wieder einsteigen

```bash
vibe resume tui-bubbletea        # oder: cd ~/projects/ris-navigator.worktrees/tui-bubbletea
export PATH=$PATH:/usr/local/go/bin:~/go/bin
uv sync && uv run pytest -q && uv run pytest -q -m network
cd apps/tui && go vet ./... && go test ./...
go test ./internal/ui -run Golden -regen      # Golden-Screens neu schreiben (nach bewusster UI-Änderung)
go build -o ris ./cmd/ris && ./ris
```
