# LexNav

## Architektur

- Der Python-Kern liegt in `packages/ris_core/src/ris_core`.
- `service.py` bündelt die Abfragen an RIS, Findok, EUR-Lex und das Parlament.
- `store.py` speichert Rechtsdaten und Nutzerdaten in SQLite.
- `bridge.py` stellt den Kern über zeilenweises JSON-RPC bereit.
- `web.py` liefert den Web-Build und WebSocket-RPC unter `/rpc` aus.
- `accounts.py` und `passkeys.py` verwalten Konten, Sitzungen und Passkeys.
- `apps/desktop` enthält Electron und den gemeinsamen React-Renderer.
- Electron spricht per IPC und Bridge mit Python, der Browser per WebSocket.
- Der Web-Build liegt in `apps/desktop/dist/web`.
- `apps/tui` enthält die Go/Bubble-Tea-App und startet dieselbe Bridge.
- `packages/core` wird der TypeScript-Kern (Phase K, `docs/TS-CORE.md`); bis K.8 bleibt Python die Referenz.
- `tests/fixtures/golden` hält die goldenen Fälle des Protokolls (`scripts/golden.py` nimmt sie auf).
- `docs/DESIGN.md` und `docs/WEBAPP.md` beschreiben Architektur und Abläufe.
- `docs/DESKTOP-PARITY.md` und `docs/TUI-PARITY.md` halten den Funktionsabgleich fest.
- `docs/WEB-OPERATIONS.md` und `docs/passkeys-tailnet.md` beschreiben Vorschau und Passkeys.

## Setup, Prüfungen und Web-Build

Im Repo-Root mit Python 3.12, uv 0.13.8 und Node 24 ausführen.

```bash
export CI=true ELECTRON_SKIP_BINARY_DOWNLOAD=1
uv sync --locked --extra web
npm install --global pnpm@11.25.0
pnpm install --frozen-lockfile --ignore-scripts   # Workspace im Root: packages/core
(cd apps/desktop && pnpm install --frozen-lockfile --ignore-scripts)

uv run --locked --extra web pytest -q -m 'not network'
pnpm --filter @lexnav/core typecheck && pnpm --filter @lexnav/core test
pnpm golden --allow-red   # goldene Fälle gegen den TS-Kern, rot erlaubt bis K.4
(cd apps/desktop && export CI=true && pnpm typecheck && pnpm test && pnpm test:renderer && pnpm build:web)
(cd apps/tui && go test ./... && go vet ./...)  # bei TUI-Änderungen
```

## Lokaler Browserstart und Screenshots

Nach dem Web-Build im Repo-Root starten. Nach dem Stoppen das temporäre
Datenverzeichnis entfernen.

```bash
local_data=$(mktemp -d)
trap 'rm -rf -- "$local_data"' EXIT
LEXNAV_DATA_DIR="$local_data" LEXNAV_WEB_DIR="$PWD/apps/desktop/dist/web" \
  LEXNAV_HOST=127.0.0.1 LEXNAV_PORT=8080 \
  uv run --locked --extra web python -m ris_core.web
```

Im zweiten Terminal. Bei UI-Änderungen die betroffene Ansicht erfassen und
beide Bilder am Issue verlinken. Die CLI-Beispiele erfassen die Startseite.

```bash
npx --yes playwright@1.59.1 install chromium
npx --yes playwright@1.59.1 screenshot -b chromium --viewport-size='390,844' http://127.0.0.1:8080/ lexnav-390x844.png
npx --yes playwright@1.59.1 screenshot -b chromium --viewport-size='1440,900' http://127.0.0.1:8080/ lexnav-1440x900.png
```

## Mobile Abnahme in der Vorschau

Der gelockte Playwright-Lauf prüft die fünf Suchbeispiele aus 2.2 auf iPhone,
Android und iPad jeweils in Hell und Dunkel. Er verwendet den Live-Reader und
legt die Belegbilder in einem Ausgabeverzeichnis ab. Für die Markierungen
einen [Passkey-Einladungslink](docs/passkeys-tailnet.md#einladung-und-wiederherstellung)
für eine neue Testadresse (z. B. `lexnav-mobile-<kennung>@example.invalid`) in
eine private Datei schreiben. Der Lauf meldet sich mit einem virtuellen
Authenticator an und löscht das angelegte Wegwerfkonto am Ende.

```bash
cd apps/desktop
export CI=true
pnpm exec playwright install chromium
LEXNAV_TEST_INVITE_FILE=/pfad/zur/privaten/einladungsdatei \
  LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:mobile
```

`LEXNAV_TEST_URL` überschreibt die Tailnet-URL für eine lokale Instanz
mit Passkeys. Die Einladungsdatei nach dem Lauf entfernen. Die temporären
Bilder nach dem Anhängen an das Issue entfernen. Für die
Geräte- und Mac-Abnahme gilt [LEX-21](/LEX/issues/LEX-21).

## Browser-Abnahme bei Störungen

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der Test startet einen
isolierten LexNav-Server, schaltet eine Findok-Antwort auf HTTP 502 und wieder
zurück und prüft EUR-Lex während der Störung. Headless-Chromium prüft auf beiden
Viewport-Größen außerdem die Trennung und Wiederverbindung des WebSockets.
Die Testdaten werden automatisch entfernt.

```bash
cd apps/desktop
pnpm exec playwright install chromium
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:outage
```

Mit `LEXNAV_TEST_URL=https://preview.example.ts.net:8443 pnpm test:outage`
läuft die Abnahme gegen die private Vorschau. Der Browser liest dabei live aus
EUR-Lex und trennt nur seinen eigenen WebSocket.

## Browser-Abnahme der freiwilligen Fehlerberichte

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der isolierte Server
stellt Passkey-Einladungen und einen kontrollierten HTTP-Fehler bereit.
Headless-Chromium prüft die Zustimmung und den Widerruf, Browser- und
HTTP-Fehler sowie die geschützte Betriebsansicht. Der Test entfernt seine
Daten automatisch.

```bash
cd apps/desktop
pnpm exec playwright install chromium
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:error-reports
```

## Browser-Abnahme der Betriebslogs

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der isolierte Server loggt auf
INFO-Ebene mit Wegwerfkonto und synthetischen Werten. Der Lauf prüft, dass nach Suche,
Dokumentöffnung und kontrollierten HTTP-, RPC- und Quellenfehlern keine Suchbegriffe,
Fehlertexte oder Zugangswerte im Log stehen, feste Fehlercodes aber sichtbar bleiben.
Aktive Rotation und Zugriffe: [Betriebshandbuch](docs/WEB-OPERATIONS.md#inhaltsfreie-betriebslogs-der-tailnet-vorschau).

```bash
cd apps/desktop
pnpm exec playwright install chromium
pnpm test:logs
```

## Browser-Abnahme der Web-Hilfe

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Headless-Chromium prüft
FAQ, Tastaturbedienung und Suchbeispiele auf iPhone-Größe und am Desktop.
Der lokale Lauf verwendet einen isolierten LexNav-Server mit Testantworten.

```bash
cd apps/desktop
pnpm exec playwright install chromium
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:help
```

Mit `LEXNAV_TEST_URL=https://preview.example.ts.net:8443` prüft derselbe Lauf
die Vorschau mit Live-Quellen. Die Bilder nach dem Anhängen an das Issue entfernen.

## Browser-Abnahme von Barrierefreiheit und Ladezeit

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der Lauf startet einen
isolierten Server mit Testantworten und Wegwerfkonten, scannt mit axe-core
(WCAG 2.x A/AA und Best Practice) Start, Anmeldung, Suche, Dokument,
markiertes Dokument, Markierungen und Hilfe auf iPhone- (390 × 844) und
Desktop-Größe (1440 × 900), je in Hell und Dunkel. Kritische und schwere
Verstöße beenden den Lauf mit Fehler; mäßige stehen als Hinweise in der Ausgabe.
Zusätzlich prüft er die Tastaturbedienung der Schnellsuche (Fokus bleibt im
Dialog, sichtbare Markierung) und misst die Startseite gedrosselt (1,6 Mbit/s,
150 ms, mobil CPU ×4): Ladezeit, LCP, CLS und Übertragungsgröße mit festen Grenzen.
`LEXNAV_TEST_VERBOSE=1` zeigt die betroffenen Elemente.

```bash
cd apps/desktop
pnpm exec playwright install chromium
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:a11y
```

## Browser-Abnahme der Wiederherstellung

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der Lauf startet eine
isolierte Instanz, legt für zwei synthetische Konten je zwei Projekte an,
sichert die Daten mit `scripts/preview-backup.py`, stellt sie in ein neues
Verzeichnis wieder her und startet dort eine frische Instanz. Beide Konten
melden sich per Passkey an und müssen genau ihre eigenen Projekte sehen.
Fehlende oder fremde Projekte beenden den Lauf mit Fehler. Die Testdaten werden
automatisch entfernt, die Live-Daten der Vorschau bleiben unberührt.

```bash
cd apps/desktop
pnpm exec playwright install chromium
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:restore
```

## Browser-Abnahme des Free/Pro-Schnitts

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der isolierte Server schaltet den Schnitt
ein (`LEXNAV_PRO_ENFORCE=1`) und stellt einen Fake-Zahlungsserver bereit, der signierte Webhooks
an `/billing/webhook` schickt. Headless-Chromium prüft Free-Hinweis, Testkauf → Pro und
Ablauf → Free (Markierung bleibt lesbar) auf iPhone- und Desktop-Größe. Der Schnitt steht in
`apps/desktop/src/shared/features.ts`, die Serverseite in `ris_core/licensing.py`
(`tests/test_licensing.py` gleicht beide ab). Umgebung: `LEXNAV_BILLING_SECRET` (Webhook-Signatur),
`LEXNAV_PRO_ENFORCE`, `LEXNAV_PRO_GRACE_DAYS` (Standard 3). Ohne `LEXNAV_PRO_ENFORCE=1` bleibt alles frei (Beta).

```bash
cd apps/desktop
LEXNAV_TEST_SCREENSHOTS=/pfad/zum/ausgabeordner pnpm test:pro
```

## Kontoabnahme in der Vorschau

Die [Einladung für ein neues Wegwerfkonto](docs/passkeys-tailnet.md#einladung-und-wiederherstellung)
mit einer Adresse der Form `lexnav-account-<kennung>@example.invalid` auf dem
Vorschauserver erstellen und vertraulich in einer privaten Datei speichern.
Im Web-Checkout mit installiertem Playwright-Chromium ausführen:

```bash
cd apps/desktop
CI=true LEXNAV_TEST_EMAIL=lexnav-account-beispiel@example.invalid \
  LEXNAV_TEST_INVITE_FILE=/pfad/zur/privaten/einladungsdatei pnpm test:account
```

Der Lauf prüft Login und Logout mit virtuellem Passkey, die Markierung in zwei
separaten Browser-Kontexten, den JSON-Download mit dem Desktop-Importer und die
Ungültigkeit der Sitzungen und des Passkeys nach der Kontolöschung.

Für Gate 2W misst derselbe Lauf auf 390 × 844 und 1440 × 900 vom sichtbaren
Startbildschirm bis zum geöffneten § 533 ABGB im Reader. Pro Suche gelten
höchstens 120 Sekunden. Der Lauf gleicht die mobile Markierung mit der
Markierung im separat angemeldeten Desktop-Kontext ab. Beide Messwerte stehen
in der Ausgabe. `LEXNAV_TEST_SCREENSHOTS` legt optional ein Ausgabeverzeichnis
für beide Reader-Ansichten mit sichtbarer Markierung fest.

Die Einladungsdatei nach dem Lauf entfernen. Der Python-Test
`tests/test_passkeys.py::test_passkey_account_lifecycle` prüft die Inaktivitätsfrist
mit kontrollierter Uhr.

## Demo-Screenshots

Nach dem Web-Build im Desktop-Verzeichnis ausführen. Der Lauf nutzt eine isolierte
Instanz ohne Netzzugriff (§ 1 MRG aus `tests/fixtures/compare`) mit Wegwerfkonten und legt je Ansicht
(Suche, Reader, Fassungsvergleich, Markierung, Hilfe) hell/dunkel auf 390 × 844 und 1440 × 900
als WebP in `docs/marketing/assets/screens/` ab. Die Bilder gehören ins Repo. `tests/test_marketing.py` prüft Vollständigkeit und Größe.

```bash
cd apps/desktop
pnpm exec playwright install chromium
pnpm screens
```

## Vorschau und CI

Wenn Git im Agenten-Checkout keine Autorenidentität hat, beim Commit
`git -c user.name='LexNav Web' -c user.email=noreply@paperclip.ing commit` verwenden.

Wenn `gh auth status` eine GitHub-Anmeldung zeigt und Git bei HTTPS nach einem
Benutzernamen fragt, den vorhandenen Zugang für den jeweiligen Git-Aufruf nutzen,
zum Beispiel mit
`git -c credential.helper= -c 'credential.https://github.com.helper=!gh auth git-credential' pull --ff-only`.

Falls fremde lokale Änderungen den Fast-Forward blockieren, in einem separaten
Worktree von `origin/main` arbeiten und den geprüften Commit mit
`git push origin HEAD:main` integrieren.

Auf dem Vorschauserver als Dienstbenutzer `ubuntu` mit eingerichtetem GitHub-Zugang
(`gh auth setup-git` für HTTPS, falls nötig) und `sudo -n` für systemd und die
Drop-ins ausführen. Der Befehl lädt `origin/main` und prüft `/health` lokal
und über Tailnet. Alternativ einen Commit als Argument angeben. Der Befehl erneuert die
systemd-IP-Allowlist aus DNS, prüft die Live-Quellen und richtet den täglichen
Backup-Timer ein. [Backup und Restore der Vorschau](docs/WEB-OPERATIONS.md#sicherung-und-restore-der-tailnet-vorschau).

Die isolierte Alarmprüfung läuft über
`uv run --locked --extra web pytest -q tests/test_preview_probe.py`.
Den Prüfpunkt und den Webhook nach dem
[Ausfallalarm-Runbook](docs/WEB-OPERATIONS.md#ausfallalarm-für-die-tailnet-vorschau)
konfigurieren.

Die Vorschau meldet Cache-Zähler im systemd-Journal. Den Abruf der Logzeilen
und die Zählweise beschreibt [Cache-Trefferquote der Tailnet-Vorschau](docs/WEB-OPERATIONS.md#cache-trefferquote-der-tailnet-vorschau).
Den Abruf der Quellenzähler und den isolierten Fehlertest beschreibt
[Quellenlast und Quellenfehler der Tailnet-Vorschau](docs/WEB-OPERATIONS.md#quellenlast-und-quellenfehler-der-tailnet-vorschau).
Die [Kontodrosselung der Tailnet-Vorschau](docs/WEB-OPERATIONS.md#kontodrosselung-der-tailnet-vorschau)
beschreibt die Proxy-Vertrauensgrenze und den isolierten Regressionstest.

```bash
scripts/deploy-preview.sh
systemctl cat lexnav-preview.service
curl -fsS https://preview.example.ts.net:8443/health
```

Prüfe nach jedem Push auf `main` den CI-Lauf für den gepushten Commit.

```bash
run_id=$(gh run list --workflow ci.yml --branch main --event push --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId --jq '.[0].databaseId // empty')
gh run watch "$run_id" --exit-status
```

Wenn GitHub noch keine Lauf-ID liefert, wiederhole die Abfrage nach kurzer Zeit.
Ein fehlgeschlagener Lauf hat Vorrang vor neuer Arbeit. Behebe den Fehler und prüfe den Lauf für den Korrektur-Commit.

Der private Vorschauserver prüft `main` nach grüner CI automatisch. Prüfe
anschließend den ausgelieferten SHA und den Healthcheck gemäß
[Betriebshandbuch](docs/WEB-OPERATIONS.md#automatische-auslieferung-der-tailnet-vorschau).
Der manuelle Rücksprung aus dem festen Betriebs-Checkout pausiert die Automatik.
Nach einem automatischen Rücksprung gilt die Sperre für den fehlerhaften SHA.
Die gezielte Freigabe im Betriebs-Checkout erfolgt mit
`scripts/deploy-preview.sh --resume-auto <sha>`.

## Definition von fertig

- Die zutreffenden Tests, Typprüfung und der Web-Build sind grün.
- Der Commit beginnt mit der Issue-Kennung und ist direkt auf `main` gepusht.
- Der Commit ist in der Vorschau ausgeliefert und `/health` ist erfolgreich.
- Das Issue verlinkt den geprüften Commit, die Testergebnisse, den Vorschau-Healthcheck
  und bei UI-Änderungen Screenshots für Mobil (390 × 844) und Desktop (1440 × 900).
- Übergabe im Status `in_review` mit Prüfreihenfolge LexNav QA → Chief.
  LexNav QA muss freigeben. Chief schließt anschließend das Issue.
  Bei Mängeln geht das Issue zur Korrektur zurück und durchläuft die QA erneut.
- Abnahmen am echten iPhone oder Mac stehen in [LEX-21](/LEX/issues/LEX-21)
  „Geräte- und Mac-Abnahme (Tim)“ und blockieren die Übergabe nicht.

## Regeln

- Der Server ist headless. Nur tatsächlich ausgeführte Prüfungen melden und
  Headless-Browser- sowie Renderer-Tests als solche kennzeichnen.
- Quellcode bleibt im Repo. Die versionierten Releases baut das Deployment aus
  Git-Commits. Konfiguration erfolgt über Umgebungsvariablen.
- Temporäre Dateien und Verzeichnisse unter `/tmp` am Ende jeder Aufgabe löschen
  (auch bei Abbruch). Arbeitsverzeichnisse immer als `/tmp/lexnav-<kennung>-XXXX`
  anlegen und mit `trap 'rm -rf -- "$dir"' EXIT` absichern; nur dieses Präfix
  erkennt die Wochenwartung als LexNav-eigen. Fremde Dateien nie anfassen.
  Zum Nachräumen: `python3 -I scripts/preview-cleanup.py --dry-run --min-age-hours 0`
  zeigen, ohne `--dry-run` löschen. Der Speicher soll unter 75 % bleiben
  ([Wochenwartung](docs/WEB-OPERATIONS.md#wochenwartung-des-speichers-der-tailnet-vorschau)).

## Version und Release

Die Version steht nur in `packages/ris_core/src/ris_core/_version.py`. Ändern mit
`python scripts/set-version.py X.Y.Z`, danach `CHANGELOG.md` ergänzen ([docs/RELEASE.md](docs/RELEASE.md)).
Nach einer Versionsänderung braucht pnpm einmal `pnpm install --frozen-lockfile --ignore-scripts`.
