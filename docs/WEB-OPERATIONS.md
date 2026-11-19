# LexNav-Webbetrieb

## Aktive Vorschau im Tailnet

`lexnav-preview.service` läuft auf `127.0.0.1:18711`. Tailscale Serve stellt
die Vorschau im Tailnet unter `https://preview.example.ts.net:8443` bereit.
Vom Repo-Root auf dem Vorschauserver als `ubuntu` ausführen.

```bash
scripts/deploy-preview.sh
systemctl cat lexnav-preview.service
curl -fsS https://preview.example.ts.net:8443/health
```

Der Befehl lädt `origin/main` und baut den Commit mit gelockten Abhängigkeiten
unter `~/.local/share/lexnav-preview/releases/<sha>`. `release.conf` setzt den
Release-Pfad und den Startbefehl. `preview.conf` setzt die Umgebung für Passkeys,
Logging und Limits. `LEXNAV_LIMIT_EXEMPT_READ_OPS=1` nimmt in der Vorschau
Such- und Leseoperationen vom Tageslimit aus. Andere RPC-Operationen und die
Lastgrenzen für Datenquellen behalten ihre Limits. Die Nutzerdaten liegen in
`/var/lib/lexnav-preview`.

Der Befehl prüft den Neustart über beide `/health`-Adressen (Loopback und
Tailnet) und aktiviert bei Fehlern automatisch die vorige Konfiguration.
Er bewahrt bis zu drei Releases auf. Für einen gezielten Rücksprung
`scripts/deploy-preview.sh <sha>` mit dem gewünschten Git-Commit ausführen.
[Passkey-Einladung und Geräteabnahme](passkeys-tailnet.md).

## Docker/Caddy für späteres Staging und Produktion

Das Compose-Staging auf dem Arbeitsserver ist außer Betrieb. Die Container
wurden entfernt. Die Profile unter `ops/` bleiben für den späteren öffentlichen
Betrieb erhalten. Das Staging-Profil veröffentlicht den Loopback-Port
`18443`. Caddy stellt dort ein Zertifikat seiner lokalen CA aus und leitet HTTP
sowie WebSocket an den Python-Kern weiter. Jedes Compose-Projekt erhält eigene
Volumes für SQLite und TLS.

```bash
cp ops/staging.env.example ops/staging.env
chmod 600 ops/staging.env
sha=$(git rev-parse HEAD)
docker build -t "lexnav-web:$sha" .
ops/release.sh lexnav-staging ops/staging.env "lexnav-web:$sha"
docker compose -f ops/compose.yml -p lexnav-staging --env-file ops/staging.env \
  cp tls:/data/caddy/pki/authorities/local/root.crt ./lexnav-staging-ca.crt
curl --fail --cacert ./lexnav-staging-ca.crt https://localhost:18443/health
```

Ein Staging-Browser braucht Zugriff auf den Loopback-Port und Vertrauen in die
Staging-CA. Für Zugang vom eigenen Rechner eignet sich ein SSH-Portforward auf
denselben lokalen Port. Staging verwendet synthetische Daten. Für echte
Anmeldemails braucht der Kern ein vom Server erreichbares, freigegebenes
SMTP-Relay mit passender Absenderadresse. Der Kern unterstützt STARTTLS und
setzt ein Relay voraus, das die Hostverbindung ohne SMTP-Login annimmt.

## CI, Container-Auslieferung und Rücksprung

LexNav CI prüft jeden Push auf `main` und jeden Pull Request gegen `main`
mit Python- und Renderer-Tests, Typprüfung und Web-Build.
Der Workflow `LexNav web image` baut bei `v*`-Tags und bei manueller
Ausführung ein Image mit dem gemeinsamen Renderer, dem gelockten
Python-Kern und den Lizenztexten.
Der ARM64-Runner baut für die Architektur des aktuellen Arbeitsservers.
Der Job prüft `/health`, die Startseite und `/drittlizenzen`, exportiert
das Image als sieben Tage verfügbares Workflow-Artefakt. Es heißt
`lexnav-web-arm64-<commit>`. Die Auslieferung erfolgt vom vorgesehenen Zielserver. Lade das
Archiv aus dem erfolgreichen Lauf für den gewählten Commit und prüfe seine
Herkunft im Workflow sowie die Architektur des Zielhosts. Lade anschließend das Image mit
`gunzip -c lexnav-web.tar.gz | docker load` und behalte die vorige freigegebene
Version lokal.

```bash
ops/release.sh lexnav-staging ops/staging.env "lexnav-web:$next_sha"
ops/release.sh lexnav-staging ops/staging.env "lexnav-web:$previous_sha"
```

Das zweite Kommando ist der Rücksprung. Die Versionsauswahl wird nach dem
erfolgreichen Compose-Healthcheck im Profil gespeichert. Prüfe danach auch
TLS, Startseite und `/rpc` am Proxy. Scheitert der Healthcheck, führe den
Rücksprung mit dem zuvor festgehaltenen SHA aus. Sichere vor einem Release mit
Datenformatänderung das Volume. Ein Imagewechsel behält die Daten und setzt
kompatible SQLite-Schemata voraus. Teste jede Wiederherstellung in einem
separaten Compose-Projekt.

## Tägliche Sicherung und Wiederherstellung

Plane auf dem Zielhost täglich ein Wartungsfenster ein. Führe `ops/data.sh backup`
mit dem aktiven Projektnamen, dem aktiven Profil und einem neuen Archivpfad aus.
Der Befehl stoppt einen laufenden Kern für eine konsistente SQLite-Kopie und
startet ihn anschließend wieder, auch wenn der Sicherungsschritt scheitert.
Er prüft das Archiv vor der Freigabe des Zielpfads. Konten, Sitzungsdaten und
Nutzerdaten werden gesichert. Der gemeinsame Cache der Rechtsdaten lässt sich
neu aufbauen und wird ausgelassen. Die Dateien enthalten personenbezogene
Daten. Das Ziel braucht Verschlüsselung, beschränkten Zugriff und eine
verbindliche Löschfrist. Für den geplanten kurzen Ausfall ist ein
Wartungsfenster im Uptime-Monitor einzuplanen.

```bash
ops/data.sh backup lexnav-staging ops/staging.env "$archive"
ops/data.sh restore lexnav-restore ops/restore.env "$archive"
docker compose -f ops/compose.yml -p lexnav-restore --env-file ops/restore.env up -d --wait
```

Nutze ein eigenes Restore-Profil mit separatem Loopback-Port, beispielsweise
18444, und einer passenden HTTPS-Origin. Stelle ausschließlich ein aus diesem
Sicherungslauf stammendes Archiv in ein leeres Volume wieder her. Prüfe
`PRAGMA integrity_check` für `accounts.db` und jede Kontodatenbank. Prüfe über
das Konto, dass ein zuvor gespeichertes Projekt und seine Einstellungen wieder
sichtbar sind und der Gastzugriff fremde Daten nicht sieht. Vor einem
Produktions-Restore sind zwischen Sicherungszeitpunkt und Restore eingegangene
Löschungen abzugleichen. Anschließend das geprüfte Restore-Projekt aus der
Vorschau nehmen.

## Überwachung und Logs

- **Uptime.** Ein separater Monitor ruft `ops/probe.sh` in kurzen,
  regelmäßigen Abständen auf. Konfiguriere `LEXNAV_HEALTH_URL` auf die
  HTTPS-Adresse von `/health`, `LEXNAV_ALERT_URL` auf das freigegebene
  Webhook-Ziel und `LEXNAV_ALERT_STATE` auf eine lokale Datei in einem
  beschreibbaren, privaten Verzeichnis. Ein lokales CA-Zertifikat kann über
  `CURL_CA_BUNDLE` eingebunden werden. Der Probe sendet einmal je bestätigtem
  Zustandswechsel `{"status":"down"}` oder `{"status":"up"}`. Fehlgeschlagene
  Zustellung wird beim nächsten Lauf erneut versucht. Verwende je Umgebung eine
  eigene Statusdatei.
- **Fehler und Quellenlast.** `/metrics` ist intern über
  `docker compose exec web` am Web-Container abrufbar. Caddy blockiert den
  öffentlichen Pfad. Der JSON-Endpunkt liefert Uptime, aktive WebSockets, HTTP
  5xx, fehlgeschlagene RPC-Aufrufe und je Quelle Anfragen, Retries, Fehlschläge
  und Ausfallstatus. RPC-Fehler umfassen auch vom Server abgewiesene Operationen.
  Bilde für Raten die Differenz zweier Messungen und berücksichtige
  Zählerresets bei Neustarts.
- **Logs.** Uvicorn-Zugriffslogs und die requestbezogenen Proxy-Logger sind
  deaktiviert. Quellenlogs protokollieren feste Statusdaten und
  Ausnahmeklassen. Weder Suchbegriffe, Dokumentinhalte noch
  Anmeldetoken gehören in die Betriebsauswertung. Docker rotiert die Logs
  je Dienst nach Größe (zwei Dateien zu je 5 MB). Die zeitliche Löschung und
  Aufbewahrung der Logs und Backups muss vor Nutzung mit echten Konten
  eingerichtet und in den Datenschutzhinweisen beschrieben sein.

## Abnahme für gehostetes Staging und Produktion

Für den vorhandenen Arbeitsserver liegt in
LEX-9 kein Nachweis zu Anbieter, EU-Standort, AV-Vertrag, Kostenrahmen oder
betrieblich zuständigem Alarmziel vor. Die lokale Alarmprüfung verwendet einen
Test-Webhook auf Loopback. Vor der Freigabe echter Konten oder einer von außen
erreichbaren Vorschau sind folgende Punkte für den konkreten Zielhost zu belegen.

| Voraussetzung | Abnahme |
| --- | --- |
| EU-Hosting | Bestehende, für LexNav freigegebene Instanz mit Anbieter, Instanzkennung und EU-Region benennen. Speicherorte für Nutzerdaten, Backups und betriebliche Logs belegen. |
| Kostenlimit | Monatlichen Höchstbetrag in EUR und verantwortliche Person festhalten. Limit bzw. Budgetalarm im Konto konfigurieren und die Zuständigkeit für Maßnahmen bei Überschreitung dokumentieren. |
| Vertrag | Verantwortliche Person bestätigt den geltenden Auftragsverarbeitungsvertrag samt Leistungsumfang für Hosting, Backups und gegebenenfalls Mail-/Alarmdienste. Prüfbeleg in LEX-9 hinterlegen. |
| Alarmziel | Verantwortliche Person benennt Kanal oder Bereitschaft und bestätigt den Testeingang vom unabhängigen Monitor. Kontrollierten Ausfall und Wiederanlauf am tatsächlichen Ziel testen. |
| DNS und TLS | Freigegebenen Staging-Namen auflösen und öffentlich vertrauenswürdiges Zertifikat prüfen. Für das Produktionsprofil `app.<domain>` und eine ACME-Kontaktadresse setzen. Caddy braucht für die TLS-ALPN-Challenge öffentlich erreichbares TCP 443. |
| Betrieb | Freigegebenen SMTP-Relay, tägliche Backup-Ausführung, geschützten Speicher, Aufbewahrungsfristen und Wiederherstellung auf dem Zielhost bestätigen. Produktion erst nach der gesonderten Launchfreigabe ausrollen. |
