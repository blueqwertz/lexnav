# Handoff: tui-split-polish

Branch `tui-split-polish` (von `main` d8e5e3f) · Worktree `~/projects/ris-navigator.worktrees/tui-split-polish`
· vps (headless) · 2026-11-18 · Auftrag: `~/projects/ris-navigator/.handoff/tui-split-polish-brief.md`
(im Hauptcheckout, untracked). PR gegen `main` offen – **nicht** gemergt.

## Änderung des Auftrags (User, während der Arbeit)

- Punkt 2 (Strg+F-Leiste/Overlays nur über der aktiven Hälfte, zwischenzeitlich präzisiert mit
  Mindestbreite ~80) wurde vom User **komplett gestrichen**: Overlays bleiben wie in `main` über der
  ganzen Breite. Es war dazu noch nichts geändert → nichts zurückgenommen. Brief entsprechend ergänzt.
- Umgesetzt ist nur Punkt 1.

## Fertig

| Commit | Inhalt |
|---|---|
| 7a73d3e | Esc schließt den Split, wenn Esc sonst nichts zu tun hat; Fußzeile/Hilfe/Toast; Doku; Tests + Goldens |

- `readerKey` „esc“ (`apps/tui/internal/ui/app.go`): Reihenfolge bleibt Auswahl/Treffer-Markierung
  (`Anchor`, `ClearTemp`) → Fassung/Vergleich (`backToLaw`) → **neu:** im Split `toggleSplit()`
  (aktive Seite bleibt, genau wie `t`). Overlays inkl. Strg+F-Leiste bekommen Esc ohnehin vorher
  (`key` → `top().Update`). In einer Fassungsansicht ohne Rücksprung-Gesetz (`vview.law == nil`,
  z. B. Watchlist-Diff) schließt Esc den Split nicht (konservativ, Esc ist dort ein No-op).
- Fußzeile im Split: „t/Esc Split zu“; Hilfe `?` (Abschnitt Split): „Esc ebenso, wenn …“;
  Toast beim Öffnen „… · t/Esc schließt“. README, DESIGN, TUI-PARITY ergänzt;
  `.handoff/tui-split.md` „Bekannt/offen“ aktualisiert.

## Tests (vps)

- `uv run pytest -q` → 207 passed
- `cd apps/tui && go vet ./... && go test ./...` grün; `-race` für `./internal/ui` grün;
  `TestTeaSplitEsc` 10× hintereinander grün.
- Neu (`split_test.go`): `TestSplitEscClosesOnlyWhenIdle` (Esc nach `?`, F2, `/`, Strg+P, Strg+G,
  Strg+F – auch mit Treffern –, Auswahl: Split bleibt, Fokus bleibt; danach Esc schließt, rechte
  Seite bleibt, TOC wieder da; außerhalb des Splits ändert Esc nichts),
  `TestSplitEscInFassungGoesToLawFirst`, teatest `TestTeaSplitEsc` mit Goldens
  `split-esc-kept-120x34` (nach Esc auf Hilfe/Strg+F/Auswahl noch Split) und
  `split-esc-closed-120x34` (nach Esc zu). Der teatest setzt `a.tick` auf no-op, damit Toasts
  stehen bleiben und die Goldens zeitunabhängig sind.
- Bestehende Split-Goldens nur wegen der Fußzeile/des Toasts neu geschrieben.
- **Headless in tmux mit echter Bridge + RIS** (120×36, Kopie der DB in der Scratchpad):
  `879 abgb` → `t` → `n`; `?` Esc, Strg+F `sitten` Enter … Esc, `v` `j` Esc, `r` Esc → Split bleibt
  jeweils; `f` Enter (Fassung) → Esc → § im Gesetz, Split bleibt → Esc → Split zu, aktive Seite
  (§ 1295) bleibt mit TOC/Griffband; weiteres Esc ändert nichts.
  **Kein Test im echten Terminal** (vps headless).

## Am Mac prüfen

```bash
cd ~/projects/ris-navigator && git fetch && git switch tui-split-polish   # bzw. eigener Worktree
uv sync && cd apps/tui && go build -o ris ./cmd/ris && go test ./... && ./ris
```

- [ ] `879 abgb` → `t` → Fußzeile zeigt „t/Esc Split zu“
- [ ] Esc bei offenem Overlay (`?`, `r`, `f`, `J`, `m`, F2, `/`) schließt nur das Overlay
- [ ] Strg+F `sitten` → Enter → Esc beendet nur die Leiste; ggf. Treffer-Markierung → Esc entfernt sie
- [ ] Auswahl (`v` / Maus ziehen) → Esc hebt nur die Auswahl auf
- [ ] `f` → Fassung → Esc → zurück zum §, Split bleibt; nochmal Esc → Split zu, aktive Seite bleibt
- [ ] Nach dem Schließen per Esc: `q`, Neustart → normaler Start (kein Split wiederhergestellt)
- [ ] Esc-Taste im echten Terminal ohne Verzögerung/Fehlinterpretation (Alt-Sequenzen)

## Bekannt / offen

- Overlays/Strg+F im Split weiterhin über der ganzen Breite – bewusst (User).
- `vibe handover` nicht benutzt (bekannter Bug); Commit/Push/PR von Hand.

## Nächster Schritt

Mac-Checkliste oben, dann PR mergen.

## Wieder einsteigen

```bash
cd ~/projects/ris-navigator.worktrees/tui-split-polish
export PATH=$PATH:/usr/local/go/bin:~/go/bin
uv sync && uv run pytest -q
cd apps/tui && go vet ./... && go test ./...
go test ./internal/ui -run 'Golden|TOCPerSide|TeaSplitEsc' -regen   # Goldens neu (nur nach bewusster UI-Änderung)
```
