# TypeScript-Kern (Phase K)

Ziel: Der Python-Kern `packages/ris_core` (~9 000 Zeilen, Abhängigkeiten httpx, starlette,
uvicorn, webauthn, typesafe-sdk) wird durch einen Kern in TypeScript ersetzt. Desktop-App und
Web-App laufen danach ohne Python, ohne `uv` und ohne Kindprozess-Bridge. Die Schritte K.1–K.8
stehen unten unter [Schritte](#schritte). Der Python-Kern bleibt bis K.8 die Referenz;
die Desktop-App und die Web-App auf Vercel (`packages/server`, `api/lexnav.ts`) verwenden den
TypeScript-Kern, die TUI und die selbst gehostete Vorschau (`web.py`) weiterhin Python.

## Warum

- **Ein Stack:** Renderer, Electron-Main und Kern in TypeScript. Typen für Ops und Antworten
  gelten an beiden Enden, keine zweite Toolchain in CI, Release und Paket.
- **Desktop-Paket:** Kein PyInstaller (bisher 2.1), keine zweite Signatur der Bridge (2.3),
  kleinerer Installer, schnellerer Start.
- **Hosting:** Der Kern läuft als Node-Dienst oder als Serverless-Funktion. Mit Python wäre
  das nur mit Umwegen möglich.

## Zielbild

```text
packages/core            TypeScript-Kern, ESM, ohne Electron- und Server-Abhängigkeiten
  src/sources/           RIS, Findok, EUR-Lex, Parlament, Jev (fetch, Limits je Quelle)
  src/parse/             XML, HTML-Blöcke, Quick Search, Fassungen/Diff
  src/store/             Interface Store + Adapter: SQLite (Desktop und Web)
  src/ops/               alle Ops als reine Funktionen (data, emit, signal) → result
  src/transports/        in-process (Electron), stdio-JSON-RPC (TUI), WebSocket, HTTP-Stream
packages/server          Web: Konten, Passkeys, Fehlerberichte, Limits, Auslieferung
apps/desktop             Electron startet den gebündelten Kern in einem Worker-Thread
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
| `error_reports.py` | 128 | `packages/server` | freiwillige Fehlerberichte |

Skripte: `third_party_notices.py` und `set-version.py` werden TypeScript. `dump_*_fixtures.py`,
`eval_jev.py` und `loadtest_web.py` werden portiert oder entfallen. Die Betriebsskripte der
VPS-Vorschau (`preview-*.py`, `deploy-preview.sh`, `tests/test_preview_*.py`) bleiben vorerst bestehen; liefert `deploy-preview.sh` den Node-Server aus.

## Vorgehen

1. **Python bleibt Referenz bis K.8.** Nichts in `packages/ris_core` löschen, bevor die
   Gleichwertigkeit belegt ist.
2. **Goldene Fälle zuerst (K.1):** Ein Skript nimmt für jede Op typische Anfragen gegen die
   Python-Bridge mit den Fixtures auf (ohne Netz) und speichert Anfrage, Ereignisse und
   Ergebnis als JSON. Der TS-Kern muss dieselben Ausgaben liefern. Abweichungen nur bewusst,
   mit Begründung in der Datei.
3. **Schrittweise umstellen:** Der Desktop bündelt den TypeScript-Kern. Für Web und TUI folgt
   die Umstellung mit den jeweiligen Transporten.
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
- **Bewusste Abweichungen vom Python-Kern:** Geschäftszahlen in der Schnellsuche
  (`gzQuery` in `packages/core/src/runtime/query.ts`): GZ nach Gerichtswort (`ogh 6 ob 123/24x`,
  `vwgh 2020/01/0001`) und GZ-Präfixe (`6 ob`, `vwgh ra 2023/01`, `vfgh e 12`, `bvwg w123`,
  `lvwg`) werden als Entscheidungs-GZ erkannt; ein `*` am Ende der GZ heißt Präfixsuche, neueste
  zuerst. Findet eine vollständige GZ nichts, sucht der Kern sie noch als Präfix (fehlender
  Prüfbuchstabe). Python liest `ogh 6 ob` als „Judikatur zur Norm § 6 OB“. Der Paritätstest führt
  die Abweichung in `PARSE_DEVIATIONS`.
- **Messung:** `node packages/core/scripts/measure.ts --core py|ts --runs 5 --scroll --desktop`,
  Ausgangswerte in `docs/logs/k1-baseline.log`.

## Prompt für den Agenten

Je Schritt ein Issue und ein Lauf. `K.x` durch den Schritt ersetzen:

> Lies `AGENTS.md` und `docs/TS-CORE.md`. Setze Schritt **K.x**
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
>   Speicher-Umsetzung, damit der Kern später auf mehreren Serverless-Instanzen läuft.
> - Gleichwertigkeit belegen: Die goldenen Fälle aus K.1 für die betroffenen Ops sind grün,
>   die zugehörigen pytest-Tests sind als vitest-Tests portiert und grün. Unterschiede zur
>   Python-Ausgabe nur, wenn das Python-Verhalten ein Fehler war, dann als Notiz im Pull Request.
> - Keine Netzanfragen in normalen Tests. Netztests nur mit eigener Markierung wie heute.
> - Am Ende: alle Prüfungen aus `AGENTS.md` grün (Python-Tests bis K.8 weiterhin),
>   „Fertig, wenn“ von K.x Punkt für Punkt prüfen, den Schritt abhaken, Abweichungen und offene
>   Fragen im Pull Request festhalten. Nur tatsächlich ausgeführte Prüfungen melden.
> - Bei Fragen zu Architektur, Abhängigkeiten oder bewusstem Verhaltenswechsel: stoppen und im
>   Issue fragen, nicht raten.

## Schritte

### [x] K.1 Gerüst und goldene Fälle
- `packages/core` (TypeScript, ESM, Node 24) und pnpm-Workspace im Repo-Root, CI mit Typecheck
  und vitest des Kerns.
- Protokoll als TS-Typen: alle Ops aus `Bridge.OPS`, Anfragen, Ereignisse, Ergebnisse, Fehler.
- Aufnahme-Skript für goldene Fälle gegen die Python-Bridge mit `tests/fixtures` (ohne Netz) und
  ein Prüfer, der dieselben Fälle gegen den TS-Kern laufen lässt.
- Ausgangsmessung mit Python: Kaltstart Desktop, `533 abgb` bis Text sichtbar, ABGB durchscrollen.

### [x] K.2 Quellen und Parser
- Quick Search (`query`, `lawcatalog`), XML/HTML, `history` (Fassungen, Diff), RIS, Findok,
  EUR-Lex, Parlament, `net` (Grenzen je Host, `Retry-After`), User-Agent, Version.
- Grenzen und Caches über Interfaces.
- **Fertig, wenn:** zugehörige pytest-Tests als vitest-Tests grün, Netztests gegen alle vier
  Quellen grün, goldene Fälle der reinen Such- und Parse-Ops grün.
- Stand (mit K.6): alle goldenen Fälle grün (52/52 Ops). Grenzen je Host liegen je Verbindung im
  `Http`-Objekt; der Server legt Allow-Liste, Takt je Quelle und einen geteilten Antwort-Cache
  mit Zusammenlegung gleicher Anfragen als `fetch`-Hüllen davor (`packages/server/src/sources.ts`,
  Port von `respcache.py` und `SourceGuard`). Abweichung: der Netztest (`pnpm --filter
  @lexnav/core smoke`) prüft nur RIS, nicht Findok, EUR-Lex und Parlament.

### [x] K.3 Speicher und Nutzerdaten
- Interface `Store` mit SQLite-Adapter. Gemeinsamer Cache der Rechtsdaten getrennt von den
  Nutzerdaten je Konto.
- Die Desktop-App öffnet die bestehende `ris.db`. Export und Import verwenden weiter das Format
  `lexnav-userdata`. Der gemeinsam genutzte Cache für Web-Konten folgt mit dem TS-Webserver.
- Stand (mit K.6): `Store(path, { shared })` hängt den gemeinsamen Rechtsdaten-Cache wie
  `store.py` als Schema `shared` an; je Konto bleibt die eigene Datei. Auf Vercel hält jede
  Instanz eine Arbeitskopie der Nutzerdatei und schreibt sie nach jeder Änderung (gzip,
  optimistische Version) nach Postgres zurück; bei gleichzeitigen Änderungen zweier Instanzen
  wird über `importData` zusammengeführt (`packages/server/src/userfiles.ts`). Abweichung:
  Einstellungen und Verlauf der älteren Kopie gehen bei einem solchen Konflikt verloren,
  Markierungen, Projekte und Beobachtungsliste nicht.

### [ ] K.4 Ops, Sitzungen und Transporte
- Alle Ops als reine Funktionen, `LawSession` über ein Sitzungs-Interface, Abbruch über `AbortSignal`.
- Transporte: in-process, stdio-JSON-RPC (TUI), WebSocket, HTTP-Stream.
- **Fertig, wenn:** alle goldenen Fälle grün und die TUI mit dem TS-Kern läuft.
- Stand (mit K.6): Ops als Funktionen, Abbruch über `AbortSignal`; Transporte in-process
  (Desktop), WebSocket und HTTP-Stream (`POST /rpc`, NDJSON, `packages/server`). Offen:
  stdio-JSON-RPC und die TUI auf dem TS-Kern.

### [x] K.5 Desktop auf TS-Kern
- Die Desktop-App bündelt `packages/core/src/runtime` mit Electron und startet den Kern in
  einem Worker-Thread. IPC und das Protokoll für Antworten, Ereignisse und Abbrüche bleiben
  kompatibel. `pnpm package` baut die App samt Drittanbieter-Lizenzen mit Node und pnpm.
- Der SQLite-Adapter liest die bisherige `ris.db` direkt. Das JSON-Exportformat ist unverändert.
- CI prüft die goldenen Desktop-Operationen gegen die Python-Aufnahmen. Der Umbau von Web und
  TUI folgt mit deren Transporten.

### [ ] K.6 Web-Server auf TS-Kern
- `packages/server`: WebSocket `/rpc` mit Allow-Liste `WEB_OPS`, Origin-Prüfung, `/health`,
  Web-Build, Konten und Passkeys, Fehlerberichte, Tageslimits je IP und Konto.
- **Fertig, wenn:** alle Browser-Abnahmen (`pnpm test:*`) gegen den TS-Server grün.
- Stand: umgesetzt in `packages/server`, auf Vercel als `api/lexnav.ts` (Fluid compute, `fra1`,
  WebSockets). WebSocket `/rpc` mit `WEB_OPS`, Origin-Prüfung, erlaubten Einstellungen,
  Limits je Konto und IP (DB-gestützt); `/health`; Landingpage `/`, Web-Build unter `/app`, ohne Anmeldung nutzbar.
  Anmeldung nur mit Passkeys (`@simplewebauthn/server`), offene Registrierung bis
  `LEXNAV_MAX_USERS` (Standard 100) Konten mit eigenem Benutzernamen; die Obergrenze wird in der
  Datenbank atomar geprüft (Postgres: Transaktion mit Advisory-Lock, SQLite: `BEGIN IMMEDIATE`),
  parallele Registrierungen überschreiten sie nicht. Ein bestehender Inhaber wird als Admin in die
  Nutzertabelle übernommen. Weitere Passkeys nur für das eigene Konto; Konto löschen per
  `POST /account/delete`. Die Web-App ist ohne Anmeldung nutzbar (Suche und Lesen, Speichern nur
  mit Konto). Rate-Limits für Suchoperationen laufen in der Datenbank (Hash je IP, nicht
  gespeichert) mit Speicher-Fallback. Sitzungscookie signiert
  mit `LEXNAV_SESSION_SECRET` (HttpOnly, Secure, SameSite=Lax), Abmelden und „auf allen Geräten
  abmelden“ (Epoche). Speicher: Postgres (Neon) auf Vercel, SQLite lokal. `LEXNAV_APP_USERS`
  entfällt. Tests: `pnpm --filter @lexnav/server test` (Software-Passkey, ohne Netz).
- Abweichungen: keine Magic-Links und Einladungen (`accounts.py`); Konten über Passkey-Registrierung;
  Fehlerberichte (`error_reports.py`) und `/metrics` sind nicht portiert, `hello` meldet daher
  keine Fehlerberichte; Rate-Limits zählen in der Datenbank, Verbindungsgrenzen je Instanz im Speicher;
  `sources_down` in `/health` ist leer (Quellenstatus je Verbindung). Die Browser-Abnahmen
  (`pnpm test:*`) laufen noch gegen den Python-Server und sind gegen den TS-Server nicht
  gelaufen – deshalb bleibt K.6 offen.

### [ ] K.7 Jev und Skripte
- Jev über HTTP oder TypeScript-SDK mit sauberem Rückfall auf Regeln und Volltext;
  `third_party_notices` und `set-version` in TypeScript.

### [ ] K.8 Python entfernen
- `packages/ris_core`, `pyproject.toml`, `uv.lock` und die Python-Tests entfallen, CI ohne Python.
- **Fertig, wenn:** goldene Fälle, Browser-Abnahmen und Desktop-Smoke grün, alte `ris.db` übernommen.
