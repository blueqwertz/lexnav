handover from vps (instance-20260901-1425) at 2026-11-18T14:50+01:00 – Desktop-App (Electron + shadcn/ui), PR offen, nicht gemergt

# Handoff: electron-app

Branch `electron-app` (von `main` 9a4900d) · Worktree `~/projects/ris-navigator.worktrees/electron-app`
· vps (headless) · Auftrag: `.handoff/electron-app-brief.md` (liegt mit im Branch). PR gegen `main`
offen – **nicht** gemergt. `vibe handover` brach am bekannten Fehler ab (`git add -A -- . ':(exclude…)'`
scheitert an ignorierten Pfaden wie `.pytest_cache`/`.venv`) → Note, Commit, Push, PR von Hand.

## branch
`electron-app`

## Fertig

| Commit | Inhalt |
|---|---|
| 402f772 | Bridge: neues Op `item_copy` (Register in anderes Projekt kopieren/verschieben) + pytest; TUI unverändert |
| 0ae13e7 | `apps/desktop`: Gerüst (electron-vite 3, React 18, Tailwind 3, shadcn/ui, pnpm), Main mit Bridge-Kindprozess, Preload, Keymap, Reader, alle Funktionen, vitest |
| 8ff71fc | Headless-Smoke der ganzen App (Electron offscreen + echte Bridge + Screenshots), Feinschliff |
| d4be970 | eigene tsconfig für Tests, Lint-Fix |
| ab024a7 | Fußzeile mit Tastenhinweisen, Kontrast-Test, Menü-Template-Check; Fix: zustand-v5-Selektoren (Endlosschleife) |
| 398f86a | Fix: ResizeObserver nach Remount (side-by-side ↔ Markup hing) |
| 259b0db | README „Desktop-App“, DESIGN „Desktop-App“, `docs/DESKTOP-PARITY.md` |
| 82d5437 | Laufzeitpakete als devDependencies (asar 1,2 MB), Sprung-Timeout im Reader |

Umfang: siehe `docs/DESKTOP-PARITY.md` (gleiche Gliederung wie TUI-PARITY, je Punkt `[x]`/`[~]`/`[–]`
mit Begründung). Kurz: durchgehender virtualisierter Reader übers ganze Gesetz (Platzhalter laden
beim Hineinscrollen, vor- und rückwärts, Scroll-Anker), TOC folgt dem Cursor-Absatz, Quick Search
(Command-Dialog, Live-Deutung, Verlauf, Abbrechen), Ergebnislisten mit Vorschau/Filter/Jev,
Split (zwei unabhängige Reader, Antwort an die fragende Seite, Setting `split` im TUI-Format),
Strg+F übers ganze Dokument mit n/p/Zähler, Verweise, Fassungen, Vergleich side-by-side ↔ Markup,
Diff, Stichtag, Judikatur, Watchlist, Zitat, Browser, Zusammenfassung (rechte Leiste),
Markierungen (1–4, x, Übersicht m), Projekte/Griffband (Seitenleiste, Alt/⌘+1…9, +, Kontextmenü),
Palette, Hilfe, Einstellungen, hell/dunkel/System, native Menüleiste, Kontextmenüs.

### Entscheidungen (nicht nachgefragt, bewusst so)

- **Struktur:** `src/main` (BridgeClient wie `rpc/client.go`, Repo-Auflösung wie TUI, Menü),
  `src/preload` (sandboxed, `window.ris`), `src/shared/keymap.ts` (einzige Keymap → Tasten,
  Hilfe, Palette, Menü-Accelerators, Tooltips), `src/renderer/src/features/*` = Ports von
  `flows.go`/`features.go`/`find.go`/`split.go`, Zustand in zustand mit 1–2 `Pane`s.
- **Versionen** bewusst auf bekannte, stabile Majors gepinnt (Electron 37, electron-vite 3, Vite 6,
  React 18, Tailwind 3, TS 5.9, ESLint 9, vitest 3) statt der neuesten (Vite 8/Tailwind 4/TS 7 …).
  pnpm 11: Build-Skripte von electron/esbuild in `pnpm-workspace.yaml` (`allowBuilds`) freigegeben.
- **Cursor = Absatz** (Balken links) statt Zeichen-Cursor; `h l w b` entfallen (native Auswahl),
  `j k` absatzweise, `v` markiert absatzweise als echte DOM-Auswahl.
- **`q` beendet nicht** (zu leicht versehentlich in einer GUI) – ⌘Q/Strg+Q. Split wird laufend
  (debounced) gespeichert, nicht nur beim Beenden.
- **⌘W** = Register des offenen Dokuments aus dem Griffband bzw. im Split die aktive Seite
  schließen, nie das Fenster; Watchlist bleibt `Strg+W` (auf dem Mac ⌃W). Linux/Windows: Strg+F4.
- Mac-Menü registriert nur ⌘-Kombinationen (Einzeltasten könnten beim Tippen auslösen); Tasten
  verarbeitet der Renderer, Menüklick unmittelbar nach derselben Taste wird ignoriert (Doppel-Schutz).
- Quick Search: erster Eintrag „Suchen: <Eingabe>“; bei leerer Eingabe ist der letzte Verlaufseintrag
  vorausgewählt (cmdk) – Enter wiederholt ihn (TUI: Enter ohne Eingabe tut nichts).
- In Ergebnislisten gehen `c`/`d` nur bei leerem Filter an Fassungen (sonst filtern sie), dazu Buttons.
- Side-by-side fällt unter 760 px Readerbreite auf Markup zurück (TUI: 100 Spalten).
- Leseschrift Serif (Iowan/Charter/Georgia …, keine Webfonts), umschaltbar; neues Setting
  `desktop_font` (nur Desktop), `ris_width` wird geteilt.
- Debug-Hook `window.__ris` (run/state/search/key/find) für den Headless-Smoke und die DevTools.
- Kein App-Icon (Electron-Standard), Pakete unsigniert.

## Tests (vps)

- `cd apps/desktop && pnpm typecheck && pnpm lint && pnpm test && pnpm build` → grün,
  **60 Tests** (9 Dateien): Keymap (inkl. „keine Doppelbelegung“), BridgeClient gegen Fake-Bridge-
  Prozess (`test/fake-bridge.cjs`: Events, parallel, Fehler, Cancel, Absturz mit stderr, fehlendes
  Binary), Repo-Auflösung, Renderer-RPC (Events je rid, Abort → cancel, Timeout), Text-Rendering
  (fett/Marker/Diff/Treffer, UTF-16-Offsets mit Emoji), Strg+F-Logik (Port von find.go), Abläufe
  mit Fake-Bridge (Öffnen, Nachladen ohne Doppelanfragen, Trefferliste/choose_law, Split: Antwort an
  fragende/geschlossene Seite, Esc schließt Split, TUI-Format speichern/wiederherstellen, Strg+F
  Sprung hinter Cursor + Umlauf, Vergleich side↔Markup + Esc zum §), Kontraste.
- `RIS_SMOKE=1 pnpm smoke` (BridgeClient ↔ echte Bridge + RIS, DB-Kopie): hello/parse/search
  879 abgb/session_open/session_toc (1380 §§)/session_search „guten Sitten“ (4 Treffer)/
  norm_history/references/cancel → grün.
- `test/smoke-electron.sh <dir>` – **ganze App headless** (Electron offscreen, Software-Rendering,
  echte Bridge, gescriptete Schritte, Screenshot je Schritt, angesehen): Start mit Quick Search;
  Tippen „533 abgb“ + Enter → § 533; Strg+G „1295“ + Enter; `/`; 879 ABGB mit TOC mittig; Bild↓/↑
  (Nachladen rückwärts ohne Sprung, §§ 878…853a); `G` → Art. 96 am Ende; Strg+F „guten Sitten“
  (4/4, Hervorhebung, Leiste); Split + Art 6 DSGVO rechts; RV 958/XXVII; EStR Rz 102 (Anker);
  4 Ob 8/25t mit Zusammenfassung; § 107 StGB `d` → side-by-side (Zeilen gleich hoch), `s` → Markup,
  im Split automatisch Markup; `v j j 3` markiert 3 Absätze blau; Rechtsklick → Kontextmenü;
  Fassungen-/Judikatur-Liste; Hilfe; hell/dunkel; Menü-Template baut (`[smoke menu]`).
  Auch das **gepackte** Linux-Binary (`pnpm package`, arm64) startet, findet das Repo und öffnet Art. 7 B-VG.
- `uv run pytest -q` → 207 passed · `cd apps/tui && go vet ./... && go test ./...` → grün (TUI unverändert).
- **Nicht getestet:** echte GUI (Fenster, Maus, Tastatur, Menüleiste, Zwischenablage, Browser,
  Drag-Selektion, Fokus/Tab), `pnpm dev`, macOS überhaupt, Windows überhaupt, `pnpm dist` (dmg).
  Grund: vps ist headless Linux; Headless-Lauf ersetzt keinen GUI-Test.

## Am Mac prüfen

```bash
cd ~/projects/ris-navigator && git fetch && vibe resume electron-app   # bzw. git worktree add … electron-app
uv sync
cd apps/desktop && pnpm i && pnpm typecheck && pnpm test && pnpm dev
```

- [ ] Start: Fenster mit Ampel links in der Titelleiste (hiddenInset), Leiste ziehbar, Quick Search offen
- [ ] `⌘K`/`/`: „533 abgb“ → Badge „Gesetz“ live, Enter öffnet § 533; Verlauf ↑↓; Esc während der Suche bricht ab
- [ ] Reader: frei durch das ganze ABGB scrollen (Trackpad, Scrollbalken ziehen), Platzhalter laden,
      die Ansicht springt beim Nachladen **nicht**; TOC-Zeile + Titelleiste folgen dem Cursor-Balken
- [ ] Tasten im Reader: `j k` `Leertaste`/`⇧Leertaste` `n p` `g G` `t` `Tab` `Esc` – keine Doppelauslösung über das Menü
- [ ] Menüleiste: Datei/Bearbeiten/Ansicht/Gehe zu/Fenster/Hilfe, ⌘-Kürzel angezeigt, Häkchen bei Ansicht, ⌘C/⌘V/⌘A in Eingabefeldern
- [ ] ⌘W schließt nur Register/Split-Seite, nie das Fenster; ⌘Q beendet; Neustart stellt Split wieder her
- [ ] Maus: Text ziehen markiert, `1`–`4` färbt, Rechtsklick → Kontextmenü (Markieren, Verweise, Fassungen, Judikatur, Beobachten, Browser, In Split öffnen) – alle Einträge einmal
- [ ] `v` dann `j j` dann `3`; `x` auf einer Markierung; `m` Übersicht (Entf löscht, Enter öffnet)
- [ ] ⌘F „guten Sitten“ → Enter springt hinter den Cursor, `n`/`p`/⌘G/⇧⌘G, Zähler, Esc
- [ ] ⌘L/Strg+G „1295“; `D` 01.01.2015; `f` → Fassung → `c` Vergleich → `s` Markup → Esc zum §; `d`; `J`; `W` + ⌃W Watchlist; `y` Zitat (in Zwischenablage?); `o` öffnet Safari/Chrome
- [ ] Split: zwei Seiten ziehbar, Klick fokussiert, Rad scrollt die Seite unter dem Zeiger, `Tab` wechselt, Vergleich in einer Hälfte → Markup
- [ ] Griffband: `+`/⌘D, ⌘1…9, Rechtsklick (oben/unten, in Projekt kopieren/verschieben, entfernen), ⌘P Projekte
- [ ] Optik hell + dunkel (System umschalten mit „automatisch“), Lesbarkeit Diff rot/grün, Marker, Badges; Serif-Schrift vorhanden?
- [ ] Danach TUI starten: dieselben Markierungen/Griffband/Theme/Split sichtbar (gemeinsame `ris.db`)
- [ ] `pnpm dist` → `dist/*.dmg` startet (unsigniert: Rechtsklick → Öffnen); gepackte App außerhalb des Repos → „Repo wählen …“

## Bekannt / offen

- Kein App-Icon, keine Signatur/Notarisierung.
- Windows nicht getestet (Pfade/Accelerators sollten passen, `augmentedPath` ist Unix-orientiert).
- Electron-Startwarnungen headless (GPU/EGL) sind vps-spezifisch und harmlos.
- `hello.db` liefert einen leeren Pfad (Store hat kein `path`) – Einstellungen zeigen „Daten:“ leer.
- Riesige Einzelteile (z. B. RV-Erläuterungen mit tausenden Absätzen) werden blockweise virtualisiert –
  ok; eine sehr lange DOM-Auswahl über Absätze außerhalb des sichtbaren Bereichs geht verloren (virtualisiert).
- Landesrecht: wie TUI nicht im Kern.

## Nächster Schritt

Mac-Checkliste oben abarbeiten (Fehler direkt im Branch beheben), dann `docs/DESKTOP-PARITY.md`
die `[~]`-Punkte auf `[x]` setzen, die am Mac bestätigt sind, dann PR mergen.

## Wieder einsteigen

```bash
cd ~/projects/ris-navigator.worktrees/electron-app
uv sync && uv run pytest -q
cd apps/desktop && pnpm i && pnpm typecheck && pnpm lint && pnpm test && pnpm build
RIS_SMOKE=1 pnpm smoke                                   # Client ↔ echte Bridge (Netz)
cp ~/.local/share/ris-navigator/ris.db /tmp/ris-copy.db && RIS_NAVIGATOR_DB=/tmp/ris-copy.db test/smoke-electron.sh /tmp/shots   # headless, Screenshots
RIS_DESKTOP_SMOKE_JS='__ris.search("879 abgb");;__ris.run("splitToggle")' RIS_NAVIGATOR_DB=/tmp/ris-copy.db test/smoke-electron.sh /tmp/shots2   # eigene Schritte (;; trennt)
cd ../tui && go test ./...                               # TUI unverändert
```

## testing
- end-to-end / GUI tests must run on the mac
