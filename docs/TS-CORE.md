# TypeScript-Kern (Phase K)

Ziel: Der Python-Kern `packages/ris_core` (~9 000 Zeilen, Abhängigkeiten httpx, starlette,
uvicorn, webauthn, typesafe-sdk) wird durch einen Kern in TypeScript ersetzt. Desktop-App und
Web-App laufen danach ohne Python, ohne `uv` und ohne Kindprozess-Bridge. Entscheidung E16 und
Hosting-Richtung E17 stehen in [LAUNCH-PLAN.md](LAUNCH-PLAN.md#entscheidungen), die Schritte
K.1–K.8 dort in Phase K.

## Warum

- **Ein Stack:** Renderer, Electron-Main und Kern in TypeScript. Typen für Ops und Antworten
  gelten an beiden Enden, keine zweite Toolchain in CI, Release und Paket.
- **Desktop-Paket:** Kein PyInstaller (bisher 2.1), keine zweite Signatur der Bridge (2.3),
  kleinerer Installer, schnellerer Start.
- **Serverless-Hosting (E17):** Der Kern läuft als Node-Funktion auf Vercel und spricht
  Neon Postgres. Mit Python wäre das nur mit Umwegen möglich.

## Zielbild

```text
packages/core            TypeScript-Kern, ESM, ohne Electron- und Server-Abhängigkeiten
  src/sources/           RIS, Findok, EUR-Lex, Parlament, Jev (fetch, Limits je Quelle)
  src/parse/             XML, HTML-Blöcke, Quick Search, Fassungen/Diff
  src/store/             Interface Store + Adapter: SQLite (Desktop), Postgres/Neon (Web)
  src/ops/               alle Ops als reine Funktionen (data, emit, signal) → result
  src/transports/        in-process (Electron), stdio-JSON-RPC (TUI), WebSocket, HTTP-Stream
packages/server          Web: Konten, Passkeys, Pro/Paddle, Fehlerberichte, Limits, Auslieferung
apps/desktop             Electron startet den Kern in einem utilityProcess (UI-Thread bleibt frei)
apps/tui                 startet `node packages/core/dist/bridge.js` statt `python -m ris_core.bridge`
```

Das **Protokoll bleibt gleich** (`{id, op, data}` → `{id, event|result|error}`, `{cancel}`,
siehe [DESIGN.md](DESIGN.md#frontend--bridge--ris_core)). Der Renderer merkt vom Umbau nichts.
Zustand, der heute im Speicher der Verbindung liegt (`LawSession`, Tageslimits, Grenzen je
Quelle), geht über Interfaces mit zwei Umsetzungen: Speicher (Desktop, ein Server) und
geteilt (Redis o. ä. für viele Serverless-Instanzen).

## Zuordnung Python → TypeScript

| Python (`ris_core/`) | Zeilen | Ziel | Hinweis |
|---|---:|---|---|
| `query.py`, `lawcatalog.py`, `models.py` | 708 | `parse/`, `types` | Quick-Search-Regeln, reine Logik, zuerst portieren |
| `xmlparse.py`, `htmlblocks.py` | 340 | `parse/` | Parser-Bibliothek nach Geschwindigkeit und Größe wählen |
| `history.py` | 804 | `parse/history` | Fassungen, Diff, BGBl/RV |
| `api.py`, `findok.py`, `eurlex.py`, `parlament.py` | 1 505 | `sources/` | `fetch`, Fixtures aus `tests/fixtures` wiederverwenden |
| `net.py`, `useragent.py`, `_version.py` | 290 | `sources/net` | Grenzen je Host, `Retry-After`, eine Version für alles |
| `service.py` | 1 161 | `ops/` | Navigator: Auflösung, Öffnen, Judikatur |
| `store.py`, `userdata.py` | 507 | `store/` | bestehende `ris.db` muss ohne Verlust weiter lesbar sein |
| `bridge.py` | 1 125 | `ops/`, `transports/` | 50 Ops (`Bridge.OPS`), `LawSession` |
| `jev.py`, `llm.py`, `shrinkwrap.py` | 644 | `sources/jev`, ggf. entfernen | Jev über HTTP oder TS-SDK, ohne Key im Paket (3.2a) |
| `web.py`, `accounts.py`, `passkeys.py` | 1 513 | `packages/server` | Allow-Liste `WEB_OPS`, Origin-Prüfung, Cookies, WebAuthn |
| `licensing.py`, `error_reports.py` | 382 | `packages/server` | Paddle-Webhook, Testphase, Abgleich mit `features.ts` |

Skripte: `third_party_notices.py` und `set-version.py` werden TypeScript. `dump_*_fixtures.py`,
`eval_jev.py` und `loadtest_web.py` werden portiert oder entfallen. Die Betriebsskripte der
VPS-Vorschau (`preview-*.py`, `deploy-preview.sh`, `tests/test_preview_*.py`) bleiben bis zum
Umzug nach E17 (W.7) und fallen dann weg. Bis dahin liefert `deploy-preview.sh` den Node-Server aus.

## Vorgehen

1. **Python bleibt Referenz bis K.8.** Nichts in `packages/ris_core` löschen, bevor die
   Gleichwertigkeit belegt ist.
2. **Goldene Fälle zuerst (K.1):** Ein Skript nimmt für jede Op typische Anfragen gegen die
   Python-Bridge mit den Fixtures auf (ohne Netz) und speichert Anfrage, Ereignisse und
   Ergebnis als JSON. Der TS-Kern muss dieselben Ausgaben liefern. Abweichungen nur bewusst,
   mit Begründung in der Datei.
3. **Umschalter statt großem Wechsel:** `LEXNAV_CORE=ts|py` in Desktop, TUI und Web. Standard
   wird `ts` erst, wenn Gate K grün ist.
4. **Tests mitportieren:** Jeder pytest-Test wird ein vitest-Test mit denselben Fixtures.
   Die Browser-Abnahmen (`pnpm test:*`) laufen unverändert gegen den TS-Server.
5. **Leistung messen:** Kaltstart Desktop, `533 abgb` bis Text sichtbar, ABGB komplett
   durchscrollen, Lasttest mit 50 Nutzern. Vorher (Python) und nachher (TS) im Log.

## Goldene Fälle und Messung (seit K.1)

- **Fälle:** `tests/golden_cases.py` beschreibt je Fall eine kurze Unterhaltung mit der Bridge.
  `tests/fixtures/golden/<fall>.json` hält dazu die gesendeten Zeilen, alle Antworten der
  Python-Bridge und die Antworten der Quellen (HTTP-Aufnahme, ab 2 KiB gzip). Uhr und Datum sind
  eingefroren (`clock`), KI und shrinkwrap aus. Format und Vergleichsregeln: `tests/golden_harness.py`.
- **Aufnehmen:** `uv run --locked --extra web python scripts/golden.py` erneuert die Antworten aus
  der gespeicherten Aufnahme (ohne Netz); `--live` nimmt die Quellen neu auf (Netz).
- **Prüfen:** `tests/test_golden.py` (pytest, Python-Referenz) und `pnpm golden` (TS-Kern, mit
  `--verbose` jeder rote Schritt). Die Anfragen des TS-Kerns müssen dieselben sein wie die
  aufgenommenen (gleiche URL und Parameter); unbekannte Anfragen zählen als Fehler.
- **Erlaubte Unterschiede** stehen in der Datei: `normalize` (Datenbankpfad, Version, Meldung des
  JSON-Parsers) und `unordered` (Ereignisse paralleler Abfragen in beliebiger Reihenfolge).
- **Messung:** `node packages/core/scripts/measure.ts --core py|ts --runs 5 --scroll --desktop`,
  Ausgangswerte in `docs/logs/k1-baseline.log`.

## Prompt für den Agenten

Je Schritt ein Issue und ein Lauf. `K.x` durch den Schritt ersetzen:

> Lies `AGENTS.md`, `docs/TS-CORE.md` und in `docs/LAUNCH-PLAN.md` Phase K. Setze Schritt **K.x**
> um, genau wie beschrieben.
>
> Rahmen:
> - Der Python-Kern `packages/ris_core` ist die Referenz und bleibt bis K.8 unverändert lauffähig.
>   Lies den Python-Code des jeweiligen Moduls vollständig, bevor du portierst. Übernimm Verhalten,
>   nicht Struktur: idiomatisches, strikt typisiertes TypeScript (`strict`, kein `any` ohne Grund),
>   ESM, Node 24, so wenige Abhängigkeiten wie möglich (Begründung für jede neue im Commit).
> - Das Protokoll (`{id, op, data}`, Ereignisse, `cancel`) und das Export-Format der Nutzerdaten
>   bleiben unverändert. Die Ops sind reine Funktionen `(ctx, data, emit, signal)`. Ein Transport
>   (in-process, stdio, WebSocket, HTTP-Stream) darf keine Fachlogik enthalten.
> - Kein Zustand in Modulvariablen. Sitzungen, Limits und Caches laufen über Interfaces mit einer
>   Speicher-Umsetzung, damit der Kern später auf mehreren Serverless-Instanzen läuft (E17).
> - Gleichwertigkeit belegen: Die goldenen Fälle aus K.1 für die betroffenen Ops sind grün,
>   die zugehörigen pytest-Tests sind als vitest-Tests portiert und grün. Unterschiede zur
>   Python-Ausgabe nur, wenn das Python-Verhalten ein Fehler war, dann als Notiz im Plan.
> - Keine Netzanfragen in normalen Tests. Netztests nur mit eigener Markierung wie heute.
> - Am Ende: alle Prüfungen aus `AGENTS.md` grün (Python-Tests bis K.8 weiterhin),
>   „Fertig, wenn“ von K.x Punkt für Punkt prüfen, den Schritt abhaken, Abweichungen und offene
>   Fragen unter „Notizen“ im Launch-Plan eintragen. Nur tatsächlich ausgeführte Prüfungen melden.
> - Bei Fragen zu Architektur, Abhängigkeiten oder bewusstem Verhaltenswechsel: stoppen und im
>   Issue fragen, nicht raten.
