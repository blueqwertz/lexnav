# Handoff: tui-doc-search

Branch `tui-doc-search` (von `origin/main` 63ce64f) · Worktree `~/projects/ris-navigator.worktrees/tui-doc-search`
· vps (headless) · 2026-11-17. PR gegen `main` offen – **nicht** gemergt; die Mac-Session testet und merged.
`tui-bubbletea` ist erledigt und wurde nicht mehr angefasst.

## Auftrag

Strg+F soll in allen Dokumenttypen funktionieren, die der Reader öffnet – gleiches Verhalten wie in
Gesetzen (ganzes Dokument inkl. Überschriften/Gliederung/Randzahlen/Artikel, Enter = nächster Treffer
hinter dem Cursor, n/p, Zähler, Cursor + TOC + Kopfzeile folgen, Esc → n/p normal).

## Fertig

| Commit | Inhalt |
|---|---|
| 6071be3 | Kern: gemeinsame Blocksuche `block_hits` (Bezeichnungen `Rz 102`, `Rn 45`/VwGH „1 Der …“, `§ 2`/`Artikel I` am Zeilenanfang, Überschriften, Text); neue Op `doc_search` für Einzeldokumente; `session_search` listet auch TOC-Gliederung (Findok-Abschnitte, RV-Dokumente, EU „Titel“); `kind_label` je Treffer; echte Fixtures je Typ + aufgezeichnete Bridge-Antworten für Go |
| 08419fe | TUI: Leiste für Einzeldokumente und alle Sitzungen; Gliederung im TOC folgt dem Cursor auch im Einzeldokument; Wortlaut „Dokument“; **Fix**: Trefferzähler steht vor dem Titel (lange EuGH-Titel schnitten ihn ab) |
| 1f8441d | TUI-PARITY.md, README, DESIGN, Hilfe |

Abgedeckt (je echtes Dokument in `tests/fixtures/docs`, pytest + go test): OGH-Entscheidung, OGH-Rechtssatz,
VfGH, VwGH, BVwG, BFG, EuGH-Urteil, BGBl (authentisch), BGBl (PDF-Archiv 1992), Findok-Richtlinie (EStR),
Regierungsvorlage (Überblick, Gesetzestext, Erläuterungen …), EU-Rechtsakt (DSGVO). Gesetze wie bisher.

**Nicht abgedeckt:** Landesrecht – der Reader kann es nicht öffnen (kein Landesrecht im Kern). LVwG-Entscheidungen
sind Entscheidungen und damit abgedeckt. EuGH-Schlussanträge/EuG laufen über denselben Pfad wie EuGH-Urteile
(Einzeldokument), ohne eigene Fixture.

Tests (vps): `uv run pytest -q` → **192 passed** · `cd apps/tui && go test ./... && go vet ./...` → grün.
Headless in tmux (120×36) mit echter Bridge + RIS geprüft: `4 Ob 144/24s` → Strg+F `prozessfinanzierer`
(1/4, `n` → 2/4), `C-311/18` → `Rn 134` (Rn-Treffer, Gliederung links folgt), `rv 958 xxvii` → `statistik`
(64 Treffer über alle 5 Teile). Kein Test im echten Terminal.

## Am Mac prüfen

```bash
cd ~/projects/ris-navigator && git fetch && git switch tui-doc-search   # bzw. eigener Worktree
uv sync && cd apps/tui && go build -o ris ./cmd/ris && go test ./... && ./ris
```

- [ ] Entscheidung (`4 Ob 144/24s`): Strg+F `revisionsrekurs`, Cursor mitten im Text → Enter springt zum nächsten Treffer danach; `n`/`p`, Zähler in Leiste + Kopfzeile, Gliederung links (Kopf/Spruch/…) folgt; Esc → Cursor bleibt
- [ ] Rechtssatz (`RS0038461`), VfGH (`G 205/2025`), VwGH (`Ra 2024/15/0009`, auch `Rn 1`), BVwG (`W108 2334399-1`), BFG (`RV/3100783/2020`)
- [ ] EuGH (`C-311/18`): `Rn 45`, `facebook`; langer Titel – Zähler bleibt sichtbar
- [ ] BGBl (`bgbl i 110/2025`: `Art. 1`), altes BGBl (`bgbl 275/1992`: `§ 2` trifft „§ 2.“, nicht § 20)
- [ ] Findok (`estr rz 102`): `Rz 102`, `liebhaberei` (Gliederung + Text); RV (`rv 958 xxvii`): `erläuterungen`; EU (`art 6 dsgvo`): `Art. 6`, `rechtmäßigkeit`
- [ ] Ende → Hinweis „Ende des Dokuments erreicht – weiter am Anfang“ (in Gesetzen „… des Gesetzes …“)
- [ ] Hinweis zum Testen per Skript: Esc und sofort danach eine Taste wird vom Terminal als Alt+Taste gelesen – beim Tippen von Hand kein Thema

## Nächster Schritt

Mac-Test, dann PR mergen. Fixtures neu ziehen (Netz): `uv run python scripts/dump_doc_fixtures.py`, danach
`REGEN=1 uv run pytest tests/test_doc_search.py` (Aufzeichnungen für Go) und `go test ./...`.

## Wieder einsteigen

```bash
cd ~/projects/ris-navigator.worktrees/tui-doc-search
export PATH=$PATH:/usr/local/go/bin:~/go/bin
uv sync && uv run pytest -q
cd apps/tui && go vet ./... && go test ./...
```
