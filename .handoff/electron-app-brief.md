# Brief: electron-app

Auftrag vom User (wörtlich, 2026-11-18):

> Baue bitte zu diesem Tool eine electron app, basierend auf shadcn ui components. Es soll von der
> Funktionalität genau gleich sein, die das TUI. Also wichtig ist etwa auch, dass man nicht nur den
> einen Paragraphen sieht, sondern auch die rundherum und durch das gesamte gesetz scrollen kann.
> UI soll vor allem funktional sein. Viel mit shortcuts aber trotzdem auch normal machbar
> (rechtsklickmenü etc). Vom Feeling her auch einfach bisschen wie die claude desktop app (claude
> code dort).

## Ziel

Neue Desktop-App unter `apps/desktop` (Electron + React + TypeScript + Vite + Tailwind +
**shadcn/ui**), funktional gleichwertig zur Go-TUI (`apps/tui`). Die TUI bleibt unverändert und
bleibt die Referenz.

## Architektur (verbindlich)

- **Kein neuer Kern.** Die App spricht wie die TUI mit der Python-Bridge
  (`uv run --project <repo> python -m ris_core.bridge`, zeilenweises JSON-RPC über stdio, siehe
  `docs/DESIGN.md` „Frontend ↔ Bridge ↔ ris_core“ und `apps/tui/internal/rpc/*`). Der
  Electron-Main-Prozess startet die Bridge als Kindprozess und reicht Requests/Events/Cancel per
  IPC (`contextBridge`, `contextIsolation: true`, kein `nodeIntegration`) an den Renderer durch.
  Gleiche Repo-/Bridge-Auflösung wie die TUI (`RIS_NAVIGATOR_REPO`, `RIS_BRIDGE`, `--repo`).
- Wenn die Bridge für die GUI etwas nicht hergibt: **minimal** in `ris_core/bridge.py` ergänzen,
  mit pytest-Test, ohne das Verhalten für die TUI zu ändern (`uv run pytest -q` und
  `cd apps/tui && go test ./...` müssen grün bleiben).
- Daten wie die TUI: dieselbe `ris.db`, dieselben Settings (Theme, `split`, `compare_layout`, …),
  damit beide Apps denselben Stand sehen.
- Paketmanager: pnpm (auf der vps vorhanden). Lockfile committen.

## Funktionsumfang

Abnahmekriterium ist **`docs/TUI-PARITY.md`** plus README „Quick Search“ / „Tasten“ /
„Split-Ansicht“ / „Änderungen, Fassungen, Watchlist“. Alles, was dort `[x]`/`[~]` ist, soll es in
der Desktop-App geben. Lege `docs/DESKTOP-PARITY.md` an (gleiche Gliederung, je Punkt Status
`[x]`/`[~]`/`[ ]`/`[–]` mit Begründung, wo es in der GUI anders gelöst ist).

Besonders wichtig:

1. **Durchgehender Reader**: nicht nur der eine §, sondern der Textstrom des ganzen Gesetzes
   (Parts, Nachladen vorwärts/rückwärts wie die TUI, `session_*`-Ops). Der User muss frei durch
   das gesamte Gesetz scrollen können; Inhaltsverzeichnis folgt der Scroll-/Cursorposition
   (aktueller § markiert, in Kopfzeile). Virtualisiert, damit große Gesetze (ABGB, ASVG) flüssig
   bleiben. Gilt analog für Findok-Richtlinien, RV-Teile, EU-Rechtsakte.
2. Quick Search (`/`, `Strg/⌘+K`) als Command-Dialog mit Live-Deutung (Typ-Badge, Alternativen),
   Verlauf, Abbrechen, Ergebnislisten mit Vorschau und Filter, Jev-Vorschläge.
3. Split-Ansicht (zwei unabhängige Reader, je eigenes TOC, aktive Seite, Bridge-Antwort landet
   auf der fragenden Seite).
4. Strg+F-Suche im ganzen Dokument (auch ungeladene Teile), Zähler, n/p.
5. Verweise `r`, Fassungen `f`, Fassungsvergleich (side-by-side ↔ Markup), Diff, Stichtag `D`,
   Judikatur `J`, Watchlist `W`/`Strg+W`, Zitat kopieren `y`, Browser `o`, Zusammenfassung `s`.
6. Markierungen (4 Farben, Übersicht `m`), Projekte (`Strg+P`), Griffband (Tabs-Leiste, `+`,
   `Alt+1…9`).
7. Command Palette (F2 bzw. `⌘⇧P`), Hilfe/Shortcut-Übersicht (`?`), hell/dunkel (System + Toggle).

## Bedienung

- **Tastatur zuerst**: die TUI-Tasten 1:1 übernehmen, wo sie in einer GUI Sinn ergeben (Einzel-
  tasten nur, wenn kein Eingabefeld fokussiert ist). Plattformüblich zusätzlich `⌘` auf dem Mac
  (⌘K, ⌘F, ⌘W schließt Tab nicht die App, ⌘, Einstellungen …). Eine zentrale Keymap-Tabelle, aus der
  Hilfe-Dialog und Menü-Accelerators generiert werden.
- **Alles auch per Maus**: Rechtsklick-Kontextmenü im Text (markieren 1–4, entfernen, kopieren,
  Zitat kopieren, Verweise, Fassungen, Judikatur, beobachten, im Browser öffnen, in Split öffnen),
  im TOC und im Griffband (schließen, in Projekt, …). Native App-Menüleiste (Datei/Bearbeiten/
  Ansicht/Gehe zu/Fenster/Hilfe) mit denselben Befehlen. Buttons/Tooltips mit Shortcut-Hinweis.
- **Look & Feel wie die Claude-Desktop-App (Code-Tab)**: ruhig, dicht, funktional. Linke
  einklappbare Sidebar (Griffband/Projekte/Watchlist/zuletzt), Hauptbereich mit Reader, optional
  rechte Leiste (Zusammenfassung/Verweise), schlanke Titelleiste (macOS `hiddenInset`), dezente
  Farben, gute Lesetypografie im Reader (Serif oder ruhige Sans, max. ~96ch), Toasts (sonner),
  shadcn `Command`, `Dialog`, `ContextMenu`, `Tabs`, `Resizable`, `ScrollArea`, `Tooltip`,
  `DropdownMenu`. Keine Spielereien.

## Arbeitsweise

- Branch/Worktree `electron-app` (bereits angelegt). Kleine, sinnvolle Commits.
- Schrittweise: (1) Gerüst + Bridge-IPC + Quick Search + Reader mit durchgehendem Scrollen und TOC,
  (2) Verweise/Fassungen/Vergleich/Diff/Judikatur, (3) Split, Strg+F, Markierungen, Projekte,
  Griffband, Watchlist, (4) Menüs, Kontextmenüs, Palette, Hilfe, Feinschliff.
- Tests: Unit-Tests (vitest) für Keymap, RPC-Client (Fake-Bridge wie `fake_test.go`), Text-
  Rendering/Diff-Darstellung. `pnpm typecheck`, `pnpm lint`, `pnpm build` grün. Wenn möglich ein
  Smoke-Test des Main-Prozesses gegen die echte Bridge ohne Fenster.
- README-Abschnitt „Desktop-App“ (Start: `cd apps/desktop && pnpm i && pnpm dev`, Build/Package).
- **vps ist headless**: GUI/E2E dort **nicht** als bestanden melden. Eine konkrete Mac-
  Checkliste in die Handoff-Note schreiben (wie in `.handoff/tui-split-polish.md`).
- Am Ende: `vibe handover "…"`, dann `.handoff/electron-app.md` ehrlich ausfüllen (fertig / offen /
  nicht verifiziert / Befehle zum Wiedereinstieg) und committen. PR **nicht** mergen.
- Nicht nachfragen, wo eine vernünftige Voreinstellung möglich ist – Entscheidungen in der
  Handoff-Note festhalten. Der User ist nicht dabei.
