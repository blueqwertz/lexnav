# Web-App: Architektur und Zielbild

Stand: 20.11.2026 · Schritt **W.1** aus [LAUNCH-PLAN.md](LAUNCH-PLAN.md) · Entscheidungen
**E12–E15** (Tabelle „Entscheidungen“ im Plan). Dieses Dokument ist die Grundlage für W.2–W.8;
dort ergänzen die Agenten ihre Begründungen (z. B. Build-Variante in W.2, ASVS-Prüfliste in W.8).

Kosten sind Richtwerte zum Zeitpunkt der Planung (netto, ohne Gewähr), **vor dem Kauf prüfen**.

## Kurzfassung (beschlossen)

| # | Entscheidung |
|---|---|
| E12 | Variante (a): Der Renderer der Desktop-App läuft als Web-Seite im Browser. `ris_core` läuft auf **einem eigenen Server in der EU** und spricht **dasselbe JSON-RPC wie heute, über WebSocket**. Ein **gemeinsamer Cache** der Rechtsdaten für alle Nutzer. |
| E13 | Konto per **Mail-Link (Magic Link)**, **keine Passwörter**. Nutzerdaten (Markierungen, Projekte, Watchlist, Verlauf, Einstellungen) je Konto am Server. Desktop bleibt ohne Konto nutzbar. |
| E14 | **PWA zuerst**, keine App-Store-Apps zum Start. |
| E15 | **Free ohne Konto** (Quick Search und Lesen) mit **Tageslimit je IP**; alles, was Daten speichert, braucht ein Konto. |

Bezahlung (Paddle, Phase 3) gehört nicht zu Phase 2W. Der Free/Pro-Schalter (`features.ts`,
Schritt 3.2) bleibt bis dahin **aus**: Wer ein Konto hat, bekommt im Web alle Funktionen (wie Pro
in der Beta). Die Grenze in 2W ist nur „mit oder ohne Konto“.

## Zielbild

```
 Browser (Desktop, Handy, Tablet; als PWA installierbar)
 ┌──────────────────────────────────────────────┐
 │ Renderer (derselbe Code wie Desktop)         │
 │  Host = Web  (Zwischenablage, window.open …) │
 │  Transport = WebSocket                       │
 │  Service Worker: App-Hülle, zuletzt Gelesenes│
 └──────────────┬───────────────────────────────┘
                │ HTTPS  app.lexnav.at   (eine Herkunft, kein CORS nötig)
                │  GET  /            statischer Web-Build
                │  POST /auth/…      Mail-Link anfordern / bestätigen, Abmelden
                │  WS   /rpc         JSON-RPC {id, op, data} → {id, event|result|error}, {cancel}
                │  GET  /health
 ┌──────────────▼───────────────────────────────────────────────────────────┐
 │ Server in der EU (ein Prozess: ris_core.web, Starlette + uvicorn, Docker)│
 │                                                                          │
 │  Anmeldung/Sitzung ── accounts.db (Konten, Mail-Link-Token als Hash,     │
 │                        Sitzungen als Hash, AGB-Version)                  │
 │  Rate-Limit ───────── je IP (ohne Konto) / je Konto, im Speicher         │
 │  Allow-Liste der Ops ─ kein Dateisystem, kein Repo, keine Server-Settings│
 │                                                                          │
 │  je WebSocket-Verbindung: Bridge(Navigator(Store))                       │
 │      Store = gemeinsamer Cache  +  Nutzerdaten des Kontos                │
 │              cache.db (alle)       users/<konto-id>.db  (bzw. ohne Konto:│
 │                                    nur im Speicher, weg beim Trennen)    │
 │                                                                          │
 │  ausgehende Abrufe: EIN HTTP-Client je Quelle für den ganzen Server      │
 │      Lastgrenze je Quelle (parallel + pro Sekunde), Backoff bei 429/503  │
 │      User-Agent LexNav/<Version> (+https://lexnav.at/bot)                │
 │      nur feste Basis-URLs (kein Abruf beliebiger URLs → kein SSRF)       │
 └───────┬──────────────┬──────────────────┬───────────────────┬────────────┘
         │              │                  │                   │
   RIS OGD-API     BMF Findok        EUR-Lex / Publications   Parlament
   data.bka.gv.at  findok.bmf.gv.at  eur-lex.europa.eu        www.parlament.gv.at
   ogd.ris.bka.gv.at                 publications.europa.eu
```

Die Quellen sehen nur den Server (eine IP, ehrlicher User-Agent), nie die IP der Nutzer.

## Ausgangslage im Code

- Renderer spricht nur über `Transport` (`apps/desktop/src/renderer/src/lib/rpc.ts`: `call`,
  `cancel`, `onEvent`) mit dem Kern, dazu Electron-Aufrufe über `window.ris` (→ `Host`, W.2).
- `serve()` in `packages/ris_core/src/ris_core/bridge.py` liest Zeilen, startet je Anfrage eine
  Task, sendet `{id, event}` / `{id, result}` / `{id, error, error_type}`, `{cancel: id}` bricht
  ab. Das Protokoll passt unverändert auf WebSocket-Nachrichten (eine Nachricht = eine Zeile).
- `Bridge.OPS` ist schon eine Liste der erlaubten Ops; der Server nimmt davon eine engere
  Allow-Liste (z. B. ohne `settings`/`set_setting` für Server-Pfade, ohne Repo-bezogene Ops).
- `Store` (`store.py`) hat **eine** SQLite mit zwei Arten von Tabellen:
  - Rechtsdaten: `cache`, `laws`, `toc`, `toc_meta` → **gemeinsam** für alle (cache.db).
  - Nutzerdaten: `highlights`, `projects`, `project_items`, `history`, `settings` und `watch`
    (Schema in `history.py`, schreibt direkt über `store.db`) → **je Konto**. W.3 trennt das in
    zwei Klassen bzw. zwei Verbindungen; dabei alle direkten `store.db`-Zugriffe mitziehen.
- `RisClient` begrenzt heute je Instanz (`Semaphore(6)`); am Server muss es **eine** Instanz je
  Quelle für alle Verbindungen geben, sonst multipliziert sich die Last mit der Nutzerzahl.
- `DOC_CACHE = 600` Dokumente je Bridge ist für eine Einzelplatz-App gedacht; am Server je
  Verbindung deutlich kleiner (z. B. 50) bzw. geparste Dokumente gemeinsam halten (W.3 misst).

## Varianten

| | (a) Kern am Server, Renderer im Browser | (b) Kern im Browser (Pyodide/WASM) | (c) eigener Web-Client + REST-API |
|---|---|---|---|
| Gleiche Oberfläche wie Desktop (E11) | ja, derselbe Renderer | ja | **nein**, zweite Oberfläche |
| Aufwand | mittel: `Host`/WebSocket-Transport (W.2), Server mit Konten (W.3/W.4) | hoch: httpx/asyncio unter Pyodide, Proxy für Quellen ohne CORS, Speicher im Browser | sehr hoch: UI neu, REST-API neu, zwei Oberflächen pflegen |
| Abrufe an die Quellen | Server, gemeinsamer Cache → **geringste Last** | jeder Browser einzeln, kein gemeinsamer Cache → höchste Last | Server, gemeinsamer Cache |
| CORS (geprüft 20.11.2026) | egal, Server ruft ab | RIS-API sendet `Access-Control-Allow-Origin: *`, **Findok, EUR-Lex, Parlament nicht** → doch ein Proxy nötig | egal |
| Start am Handy | klein (nur JS/CSS) | mehrere MB Python-Laufzeit vor dem ersten Treffer | klein |
| Datenschutz | Server sieht Suchbegriffe (nicht loggen, Datenschutzerklärung) | am besten: alles lokal | wie (a) |
| Daten zwischen Geräten | ja, je Konto (Gate 2W: Markierung am Handy → Desktop) | nein (ohne zusätzlichen Sync-Server) | ja |
| Pro/Lizenz am Konto (Phase 3) | Prüfung am Server | Prüfung im Browser = umgehbar | Prüfung am Server |
| Laufende Kosten | ein kleiner Server (siehe unten) | fast null, aber Proxy | wie (a) |

**Ergebnis: (a)** (E12). (b) scheitert an CORS von Findok/EUR-Lex/Parlament, an der Last am RIS
ohne gemeinsamen Cache und am Gate 2W (Daten über Geräte). (c) widerspricht E11 und verdoppelt die
Pflege.

## Hoster (EU)

| Anbieter | Sitz / Rechenzentrum | Passender Server | Richtpreis | Bemerkung |
|---|---|---|---|---|
| **Hetzner Cloud** (Empfehlung) | DE (Firma) / Falkenstein, Nürnberg | CX22 (2 vCPU, 4 GB) → CX32 (4 vCPU, 8 GB) | ~5 € → ~8 €/Monat, Backups +20 % | AV-Vertrag online, europäische Firma (kein US-CLOUD-Act), Firewall, Snapshots |
| Scaleway | FR / Paris, Amsterdam | DEV1-M / PLAY2 | ~10–20 €/Monat | europäische Firma, Managed DB möglich |
| Fly.io | US (Firma) / Region Frankfurt | shared-cpu 2× 2 GB + Volume | ~10–20 USD/Monat | einfaches Deploy, aber US-Unternehmen → in der Datenschutzerklärung Drittlandbezug erklären |

Empfehlung: **Hetzner**, ein Server je Umgebung (`staging`, `production`, W.7), Docker-Image aus
CI. Konto und AV-Vertrag legt der Gründer an (👤 W.7).

## Datenbank

- **SQLite** statt Postgres zum Start: Der Kern kann es schon, keine zweite Datenbank-Software,
  Sicherung als Datei. Aufteilung:
  - `cache.db` – gemeinsamer Cache der Rechtsdaten (WAL-Modus, ein Schreiber).
  - `users/<konto-id>.db` – Nutzerdaten je Konto. Datentrennung ist damit physisch: eine
    Verbindung öffnet nur die Datei ihres Kontos (Test in W.3). Konto löschen = Datei löschen +
    Zeile in `accounts.db` (W.4). Export = dieselbe Datei als JSON (Format aus 4.5).
  - `accounts.db` – Konten (E-Mail, angelegt, AGB/Datenschutz-Version + Zeitpunkt), offene
    Mail-Link-Token und Sitzungen (nur als SHA-256-Hash).
- Grenze: SQLite-Dateien setzen **einen** Server voraus. Erst wenn ein Server nicht mehr reicht
  (weit über 1 000 aktive Nutzer, siehe Kosten), auf Postgres umsteigen; die Trennung
  Cache/Nutzerdaten bleibt dieselbe.
- Sicherung: täglich `sqlite3 .backup` von `accounts.db` und `users/` auf eine Hetzner Storage
  Box (~4 €/Monat) bzw. Objektspeicher, mit Wiederherstellungs-Test (W.7). `cache.db` braucht
  keine Sicherung (lässt sich neu laden).

## Anmeldung (E13)

Eigene Umsetzung im Server, kein Anmelde-Anbieter (weniger Auftragsverarbeiter, wenig Code):

1. Nutzer gibt E-Mail ein → Server erzeugt 32 Byte Zufall, speichert nur den Hash, gültig
   **15 Minuten, einmal verwendbar**, und schickt den Link per Mail.
2. Der Link öffnet eine Seite mit Knopf „Anmelden“ (POST). So lösen Link-Scanner der Mail-Programme
   (die Links vorab per GET öffnen) die Anmeldung nicht aus.
3. Bei der ersten Anmeldung: Zustimmung zu AGB/Datenschutz mit Version speichern (wie
   `eula_accepted`, 1.7).
4. Sitzung als Cookie `__Host-lexnav_session` mit `HttpOnly`, `Secure`, `SameSite=Lax`, Pfad `/`;
   am Server nur der Hash. Läuft nach **30 Tagen ohne Nutzung** ab (W.4), Abmelden löscht sie.
5. WebSocket `/rpc`: Cookie wird beim Upgrade mitgeschickt; der Server prüft zusätzlich den
   `Origin`-Header (nur `app.<domain>` bzw. die Staging-Adresse), damit fremde Seiten keine
   Verbindung im Namen des Nutzers öffnen (Cross-Site WebSocket Hijacking).
6. Schutz gegen Missbrauch: Mail-Link-Anforderungen begrenzt je IP und je Adresse (z. B. 5/Stunde),
   gleiche Antwort egal ob die Adresse ein Konto hat (keine Konten-Abfrage von außen).

Passkeys: nicht zum Start (E13 = Mail-Link). Später als zweite Anmeldeart möglich, ohne das
Datenmodell zu ändern.

Mail-Versand (👤 W.4): Anbieter mit Sitz/Region in der EU, z. B. **Brevo** (FR, Gratis-Stufe
~300 Mails/Tag) oder Mailjet (FR). Bei 1 000 Nutzern und 30-Tage-Sitzungen sind das grob
1 000–3 000 Mails/Monat → Gratis-Stufe oder wenige €/Monat. Absender `noreply@<domain>` nach 7.0,
bis dahin die Vorschau-Adresse des Anbieters.

## Free im Web (E15)

| | ohne Konto | mit Konto (bis Phase 3: alle Funktionen) |
|---|---|---|
| Quick Search, Lesen, Inhaltsverzeichnis, Suche im Dokument, Zitat kopieren, im Browser öffnen | ✅ mit Tageslimit je IP | ✅ |
| Markierungen, Projekte/Griffband, Watchlist, Verlauf über Sitzungen | – (Hinweis „Kostenloses Konto anlegen“) | ✅ |
| Gespeichert am Server | nichts (Nutzerdaten nur im Speicher der Verbindung) | `users/<konto-id>.db` |

- Tageslimit je IP: Richtwert **200 Anfragen an den Kern pro Tag** ohne Konto, mit Konto höher
  (z. B. 2 000). Werte nur über Umgebungsvariablen (W.3), in der Beta messen und in 6.4 bestätigen.
- IPv6 wird je /64-Netz gezählt (sonst wechselt ein Gerät beliebig die Adresse).
- Kanzleien/Mobilfunk teilen sich oft eine IP → Limit großzügig, Meldung bei Erreichen:
  „Tageslimit ohne Konto erreicht – mit kostenlosem Konto weiterarbeiten“.
- Datenschutz: Zähler nur im Speicher, IP als Hash mit täglich wechselndem Salz, nach 24 h weg.
  Keine Suchbegriffe/Inhalte in Logs.
- Davon getrennt und wichtiger für das RIS: die **Lastgrenze je Quelle für den ganzen Server**
  (W.3). Sie gilt unabhängig von Konto und IP.

## Pro-Status am Konto (Plan 3.2, Web-Teil)

Der Server kennt je Konto einen Plan (`billing.db`, Tabelle `entitlements`; Migration beim Öffnen).
`Licenses.plan()` liefert `{tier: free|pro, beta, pro_until, canceled, trial}`; die Prüfung der
Pro-Funktionen passiert im WebSocket-Handler (`web.py`, `licensing.py`: `PRO_OPS`, `PRO_KINDS`), nicht
im Browser. `features.ts` ist die eine Stelle für den Schnitt im Renderer (Hinweis „Pro testen“);
`tests/test_licensing.py::test_server_cut_matches_features_ts` gleicht beide Listen ab.

- **Schalter:** `LEXNAV_PRO_ENFORCE=1` schaltet den Schnitt ein, sonst bleibt alles frei (Beta).
- **Setzen:** nur intern. Signierter Webhook `POST /billing/webhook` (später Paddle-Adapter) oder der
  Admin-Befehl auf dem Server (kein öffentlicher Weg):
  `LEXNAV_DATA_DIR=… uv run --locked --extra web python -m ris_core.licensing grant-pro|grant-trial|revoke|show <konto> [--days N]`
- **Testphase:** 14 Tage Pro, einmal je Konto, ohne Kulanzfrist; ein Kauf ersetzt sie.
- **Ablauf:** Abo gilt bis `period_end` plus Kulanz (`LEXNAV_PRO_GRACE_DAYS`, Standard 3), danach Free.
  Lesen, Markierungen, Verlauf, Export und Löschen bleiben in Free offen; nichts wird gelöscht.
- **Konten sind getrennt:** der Plan hängt an der Konto-Kennung, Test mit zwei Konten.
- Annahmen zu Lücken in `docs/PRICING.md`: Testphase je *Konto* (Organisation ist technisch nicht
  erkennbar); Gäste ohne Konto sind bei eingeschaltetem Schnitt Free; Kanzleilizenz erst mit Zahlungsanbieter.

## Mobil (E14)

PWA (W.6): Web-Manifest, Icons, Service Worker; „Zum Home-Bildschirm“ auf iOS und Android.
Keine Store-Apps zum Start (Apple/Google-Gebühren und Review, eigene Konten, Kosten). Eine native
Hülle (z. B. Capacitor) erst bei Nachfrage (8.3). Push-Benachrichtigungen für die Watchlist sind
mit PWA auf iOS erst ab Installation möglich – nicht Teil von 2W.

## Last am RIS und den anderen Quellen

- Gemeinsamer Cache: Der Server verwendet vorhandene Cache-Einträge für alle Nutzer wieder.
- Eine Lastgrenze je Quelle (Richtwert: höchstens 4 parallele Abrufe und 5 Abrufe/Sekunde über alle Hosts derselben Quelle),
  Backoff bei 429/503 mit `Retry-After` (zusammen mit 4.3). W.3 weist mit 50 simulierten Nutzern
  nach, dass die Grenze hält (Log).
- `session_prefetch` (Vorladen beim Scrollen) zählt mit und wird bei voller Grenze zurückgestellt.
- Die Mails an BKA und BMF (1.6) werden vor dem Versand um den Server-Zugriff ergänzt
  (gemeinsamer Cache, Lastgrenze, eine IP, User-Agent) – siehe Plan 1.6.

## Kosten (Richtwerte, ohne Bezahl-Anbieter)

Annahme: „aktiv“ = mindestens einmal im Monat; gleichzeitig verbunden sind ~5–10 % davon.
Speicher je Verbindung nach Verkleinern von `DOC_CACHE` grob 20–50 MB (W.3 misst nach).

| Posten | 100 aktive Nutzer | 1 000 aktive Nutzer |
|---|---|---|
| Server `production` (Hetzner) | CX22 ~5 € | CX32 ~8 €, bei Bedarf CPX31 ~15 € |
| Server `staging` | CX22 ~5 € | CX22 ~5 € |
| Backups (Snapshots +20 %, Storage Box) | ~5 € | ~6 € |
| Mail-Versand | 0 € (Gratis-Stufe) | 0–10 € |
| Überwachung (Uptime, Fehler) | 0 € (Gratis-Stufen bzw. selbst betrieben) | 0–10 € |
| **Summe je Monat** | **~15 €** | **~20–45 €** |

Nicht enthalten: Domain (7.0), Jev/KI-Kosten (E8, 3.2a), Paddle-Gebühren (Phase 3). Je aktivem
Nutzer also ~0,02–0,15 €/Monat Server-Kosten – für 6.4 einrechnen.

## Datenschutz (für 1.7 / W.4)

Neu gegenüber der Desktop-App, in `docs/legal/DATENSCHUTZ.md` und den AGB zu ergänzen (W.4):
Konto (E-Mail), Nutzerdaten am Server, Sitzungs-Cookie (technisch notwendig, kein Banner nötig),
IP-Hash für das Tageslimit, Hoster und Mail-Anbieter als Auftragsverarbeiter, Speicherdauer der
Logs und Sicherungen, Löschen und Export (Art. 17/20). Keine Analyse-/Tracking-Dienste.

## W.2 im Browser starten

Der Web-Build ist ein zweiter Vite-Build in `apps/desktop`. Beide Builds verwenden dasselbe
HTML, denselben Renderer sowie dieselben Tailwind-Einstellungen und npm-Abhängigkeiten.
`lib/host.ts` bindet den Renderer in Electron an das Preload-API und im Browser an den
WebSocket auf `/rpc`. Vite leitet den WebSocket im Entwicklungsbetrieb an den lokalen
Python-Server weiter. Der Origin bleibt dabei erhalten.

Den lokalen Kern aus dem Repo-Wurzelverzeichnis starten:

```sh
uv sync --locked --extra web
LEXNAV_DATA_DIR="$PWD/.tmp/lexnav-web-dev" LEXNAV_HOST=127.0.0.1 \
  uv run --locked --extra web python -m ris_core.web
```

In einem zweiten Terminal aus dem Repo-Wurzelverzeichnis:

```sh
cd apps/desktop
pnpm install --frozen-lockfile
pnpm dev:web
```

Die App ist unter **http://127.0.0.1:5173/** erreichbar. Bei einem anderen Port für den Kern
das Proxy-Ziel mit `LEXNAV_WEB_DEV_CORE` setzen (Standard `http://127.0.0.1:8080`).
`dev:web` erzeugt beim Start auch die Drittlizenzen. Der Lizenzcheck prüft die JavaScript-Pakete
des Web-Bundles und die Python-Pakete des Servers. Unter `/drittlizenzen` stehen die Texte der
mit dem Web-Bundle ausgelieferten Komponenten.

Den statischen Build aus demselben App-Verzeichnis mit `pnpm build:web` erzeugen. Danach aus dem
Repo-Wurzelverzeichnis mit dem Python-Server ausliefern:

```sh
LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" LEXNAV_DATA_DIR="$PWD/.tmp/lexnav-web-dev" \
  LEXNAV_HOST=127.0.0.1 uv run --locked --extra web python -m ris_core.web
```

Dann unter **http://127.0.0.1:8080/** öffnen. HTML, Drittlizenzen und WebSocket kommen hier
vom selben Server. Beim Verbindungsverlust bleiben geladene Texte sichtbar. Offene Anfragen
enden mit einem Verbindungsfehler. LexNav baut die Verbindung automatisch neu auf und öffnet
die sichtbaren Dokumente erneut, damit der Reader wieder weitere Abschnitte laden kann.

### Prüfstand für W.2

- Chromium gegen den echten lokalen `ris_core.web`, im Vite-Entwicklungsmodus und mit dem
  statischen Build. Quick Search `879 abgb` öffnete § 879 ABGB aus dem RIS. Navigation über
  das Inhaltsverzeichnis und mit `n`/`p` funktionierte. Quellenhinweis, Datenschutz und
  Drittlizenzen waren sichtbar. Die Befehlspalette blendete Electron-Befehle aus.
- Beim Neustart des Python-Servers zeigte der Browser die Unterbrechung an, verband sich erneut
  und stellte die geöffnete Stelle wieder her. Der Browser übernahm den Wechsel des System-Themes.
- `pnpm test:renderer` führte jeweils 57 Tests mit Electron- und Web-Host aus.
  Darunter sind parallele WebSocket-Anfragen, Ereignisse, Abbruch und Wiederverbindung.
- `pnpm build` und `bash test/smoke-electron.sh` liefen unter Linux headless mit echtem Kern.
  Der Smoke-Test erzeugte zehn Screenshots und öffnete ABGB, DSGVO und eine OGH-Entscheidung.
- Der Browser zeigt gescannte BGBl-Originale über einen Link zur Quelle. Anonyme Sitzungsdaten
  liegen nur für die Dauer der Verbindung im Server-Speicher. Impressum und Bedingungen für
  die Veröffentlichung bleiben offen. Für den lokalen Browser-Test gilt der
  [technische Datenschutzhinweis](legal/DATENSCHUTZ-WEB.md).
- `pnpm typecheck` war erfolgreich. `pnpm lint` meldet den vorhandenen Regex-Fehler
  (`no-useless-escape`) in `apps/desktop/src/main/index.ts`.
- Vite meldet für das Web-Bundle rund 626 kB JavaScript (199 kB gzip) und eine Chunk-Größenwarnung.
  Die Web-Optimierung gehört zu W.5.

## Offen für spätere Schritte

- W.3: genaue Allow-Liste der Ops, Messung Speicher je Verbindung, Werte der Lastgrenze.
- Sync Desktop ↔ Web (Anmeldung in der Desktop-App mit dem Konto): nach Phase 3, optional.

## W.4 mit lokalem Mail-Empfänger starten

Den Web-Build mit `pnpm build:web` in `apps/desktop` erzeugen. Aus dem Repo-Wurzelverzeichnis
einen lokalen SMTP-Empfänger starten, zum Beispiel Mailpit:

```sh
docker run --rm --name lexnav-mailpit \
  -p 127.0.0.1:1025:1025 -p 127.0.0.1:8025:8025 axllent/mailpit
```

Der Kern liefert Oberfläche und Kontoseiten am selben Origin aus:

```sh
uv sync --locked --extra web
LEXNAV_DATA_DIR="$PWD/.tmp/lexnav-web-dev" LEXNAV_HOST=127.0.0.1 \
  LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" \
  LEXNAV_ACCOUNT_ORIGIN=http://127.0.0.1:8080 \
  LEXNAV_SMTP_HOST=127.0.0.1 LEXNAV_SMTP_PORT=1025 \
  uv run --locked --extra web python -m ris_core.web
```

In der App unter `http://127.0.0.1:8080/` **Konto** öffnen und eine Testadresse eingeben.
Der Link liegt unter `http://127.0.0.1:8025/` im Mailpit-Postfach. Bei Vite den Origin des
Browsers setzen, etwa `LEXNAV_ACCOUNT_ORIGIN=http://127.0.0.1:5173`; Vite leitet `/account` und
`/rpc` an den Kern weiter. Ohne `LEXNAV_ACCOUNT_ORIGIN` läuft der Server im Gastbetrieb.
`LEXNAV_MAIL_FROM` setzt den Absender und `LEXNAV_SMTP_STARTTLS=1` aktiviert STARTTLS zum Relay.

Konten und Tageslimits laufen in einem Serverprozess. Der lokale Test verwendet versionierte
Testtexte. Für die nächste Abnahme sind ein tatsächlich zustellender SMTP-Relay mit Absender,
die HTTPS-Domain und die rechtliche Freigabe der Web-Texte offen.

### Serverprüfung

`uv run --locked --extra web python scripts/loadtest_web.py --users 50` verwendet lokale
Testtransporte für RIS, Findok, EUR-Lex und Parlament. Der Test misst ausgehende Abrufstarts
und parallele Abrufe an diesen Transporten. Die Vorschau protokolliert die
[Cache-Trefferquote im internen Journal](WEB-OPERATIONS.md#cache-trefferquote-der-tailnet-vorschau).

## PWA auf iPhone und Android abnehmen

Die PWA ist im Produktions-Build verfügbar. Für die Geräteprüfung eine
HTTPS-Instanz mit diesem Build verwenden.

1. **iPhone mit Safari**. Im Teilen-Menü „Zum Home-Bildschirm“ wählen. Das
   LexNav-Icon auf dem Home-Bildschirm prüfen und die App darüber starten.
   LexNav soll ohne Safari-Adressleiste öffnen.
2. **Android mit Chrome**. Im Chrome-Menü „App installieren“ oder „Zum
   Startbildschirm hinzufügen“ wählen und die installierte App über das LexNav-Icon
   starten. LexNav soll ohne Chrome-Adressleiste öffnen.
3. Auf beiden Geräten online nach `879 abgb` suchen und § 879 öffnen. In
   den Flugmodus wechseln, LexNav schließen und über das Icon neu starten.
   „Zuletzt gelesen · offline verfügbar“ öffnen, § 879 lesen und bei
   „Suche“ die Meldung zur fehlenden Internetverbindung prüfen.
4. Netz wieder einschalten. Mit einem Testkonto am Dokument eine Markierung
   mit Notiz anlegen und abmelden. Erneut offline starten und § 879 öffnen.
   Der öffentliche Text bleibt lesbar. Markierung, Notiz und Kontoseite
   stehen offline nicht zur Verfügung.
5. Auf der HTTPS-Instanz einen geänderten Produktions-Build bereitstellen,
   während die bisherige App installiert ist. LexNav in den Vordergrund
   holen, bei Bedarf die Schnellsuche schließen und „Neue Version – neu laden“
   wählen. Nach dem Neuladen erneut offline starten und § 879 lesen.

## W.8 Sicherheitsprüfung

Prüfliste für den Umfang aus dem Launchplan, orientiert an [OWASP ASVS 5.0.0,
Stufe 1](https://asvs.owasp.org/).

| Bereich | Nachweis im Repository |
| --- | --- |
| Anmeldung und Sitzungen (V6/V7) | `test_accounts.py` prüft Zustimmung, einmalige Nutzung und Ablauf der Mail-Links, Cookie-Attribute, Abmeldung und Sitzungsablauf. Tokens liegen gehasht in SQLite. Der WebSocket prüft den Origin und beendet widerrufene Sitzungen. |
| Berechtigungen und Datentrennung (V8) | `test_web.py` prüft die RPC-Freigaben und parallele Konten mit separaten SQLite-Dateien. `test_accounts.py` prüft kontogebundenen Export und Löschung. Neue Core-Operationen benötigen einen expliziten Eintrag in `WEB_OPS`. |
| Eingaben und Quellen (V2/V4) | Kontoformulare begrenzen Typ, Origin, Größe und Felder. RPC begrenzt die Nachrichtengröße und prüft die Struktur. Der gemeinsame HTTP-Transport prüft jede Anfrage einschließlich Redirects auf den fest gelisteten HTTPS-Host und Port 443. `test_web.py` prüft den Transport und die RPC-Grenzen. |
| Rate-Limits (V2) | Tests decken IP-, Konto-, Verbindungs- und Mail-Limits ab. `scripts/loadtest_web.py` misst Abrufrate und Parallelität je Rechtsquelle mit lokalen Transporten. |
| Browser (V3) | HTTP-CSP für die App erlaubt Skripte und WebSocket-Verbindungen vom eigenen Origin. Inline-Stile bleiben für das Layout erlaubt. Kontoantworten tragen `no-store`; der Service Worker speichert nur die öffentliche App-Hülle. Der Offline-Speicher nutzt eine Projektion öffentlicher Dokumentdaten. |
| Transport und Geheimnisse (V12/V13/V16) | Caddy terminiert TLS, setzt HSTS und sperrt öffentliche Metriken. Der Anwendungscontainer veröffentlicht keinen eigenen Port. STARTTLS prüft Zertifikat und Hostname des Relays. Konto- und Webserver-Tests prüfen den Umgang mit Sitzungen sowie die Ausgabe sanitierter Fehler und Metriken. |
| Abhängigkeiten (V15) | Der Image-Workflow führt `pip-audit` für die gesperrten Python-Web-Abhängigkeiten und `pnpm audit --prod` für den Renderer aus. |

Lokal bestanden 264 Python-Tests und je 59 Renderer-Tests im Web- und
Electron-Modus. Chromium lud den Produktionsbuild mit Service Worker und
erfolgreichem WebSocket-Aufruf ohne CSP-Verletzung. Im Lasttest mit 50 Nutzern
wurden 150 von 150 Anfragen beantwortet. Jede Quelle blieb bei höchstens
5 Abrufstarts pro Sekunde und 4 parallelen Abrufen. Beide Abhängigkeitsaudits
meldeten keine bekannten Schwachstellen.

### Ausstehende Nachweise für gehostetes Staging

- Das bereitgestellte Image und die Caddy-Konfiguration am freigegebenen HTTPS-Ziel
  prüfen. Dazu gehören vertrauenswürdiges Zertifikat, HSTS, Origin-Prüfung,
  private Metriken und Quellabrufe einschließlich realer Redirects.
- Magic-Link-Zustellung mit dem freigegebenen SMTP-Relay prüfen. Mit zwei Testkonten
  Abmeldung, Datenisolierung und Offline-Verhalten unter Safari und Chrome bestätigen.
- Ausgehende Firewall-Regeln sowie Zugriff und Ablage für Betriebsgeheimnisse,
  Logs und Backups am Zielhost belegen. Die Voraussetzungen für den Zielhost stehen
  in [WEB-OPERATIONS.md](WEB-OPERATIONS.md#abnahme-für-gehostetes-staging-und-produktion).
