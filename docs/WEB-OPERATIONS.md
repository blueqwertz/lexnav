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
unter `~/.local/share/lexnav-preview/releases/<sha>` und installiert
`ops/preview/lexnav-preview.service` als Basis-Unit. `release.conf` setzt den
Release-Pfad und den Startbefehl. `preview.conf` setzt die Umgebung für den
Webdienst. `LEXNAV_LIMIT_EXEMPT_READ_OPS=1` nimmt in der Vorschau
Such- und Leseoperationen vom Tageslimit aus. Andere RPC-Operationen und die
Lastgrenzen für Datenquellen behalten ihre Limits. Die Nutzerdaten liegen in
`/var/lib/lexnav-preview`.

Der Befehl prüft den Neustart über Loopback und Tailnet. `egress.conf`
erlaubt über systemd die IP-Adressen der im Web-Kern freigegebenen Quellhosts,
die Loopback-Verbindung zu Tailscale Serve und den lokalen DNS-Stub. Die
HTTPS- und Host-Allowlist des Kerns gilt weiterhin für jeden Abruf. Die
IP-Liste stammt aus der DNS-Auflösung beim Deployment. Bei einer Änderung
der Quelladressen erneut `scripts/deploy-preview.sh` ausführen. Der Befehl
prüft TLS zu allen Quellen mit der neuen IP-Liste in einer temporären Unit.
Nach dem Umschalten verlangt er Treffer für RIS, Findok, EUR-Lex und Parlament
über WebSocket sowie `sources_down: []`. Ein Fehler beim Umschalten stellt
die vorige Basis-Unit und ihre Drop-ins wieder her, startet das vorige Release
und prüft erneut beide Health-Endpunkte.

Der Befehl bewahrt das aktive und das vorige Release sowie ein weiteres
Release auf. Das letzte für Backups verwendete Release bleibt bei einem
Rücksprung auf ältere Commits verfügbar. Für einen gezielten Rücksprung
`scripts/deploy-preview.sh <sha>` mit dem gewünschten Git-Commit ausführen.
Für Commits ohne versionierte Basis-Unit verwendet das Skript die Unit aus
dem Checkout, aus dem es gestartet wurde.
[Passkey-Einladung und Geräteabnahme](passkeys-tailnet.md).

Der gemeinsam verwendete Tailnet-Hostname bleibt gemäß Betreiberentscheidung
ohne HSTS. HSTS ist für den Betrieb mit eigener Domain vorgesehen.

### Automatische Auslieferung der Tailnet-Vorschau

`lexnav-preview-deploy.timer` startet die erste Prüfung nach 30 Sekunden und
prüft zwei Minuten nach jedem abgeschlossenen Versuch erneut. Der Befehl
verwendet den aktuellen Commit von GitHubs `main`, prüft den jüngsten
Push-Lauf von `ci.yml` für diesen SHA und baut das Release nur bei
`completed / success`. Vor dem Umschalten prüft er CI und Branch-Spitze
erneut. Ein bereits aktiver SHA wird übersprungen. Manuelle und automatische
Deployments teilen sich dieselbe Sperre.

Die Systemd-Units verwenden den festen Betriebs-Checkout
`/home/ubuntu/projects/ris-navigator`. Die folgende Einrichtung als `ubuntu`
ausführen, sobald der Commit mit der Automatik auf `main` grün ist. Bei
Änderungen am Deploy-Skript oder an den Units den Betriebs-Checkout und die
Units über dieselben Schritte aktualisieren.

```bash
cd /home/ubuntu/projects/ris-navigator
gh auth status
git config --local credential.https://github.com.helper '!gh auth git-credential'
git pull --ff-only
systemd-analyze verify ops/preview/lexnav-preview-deploy.{service,timer}
sudo -n install -m 0644 ops/preview/lexnav-preview-deploy.{service,timer} /etc/systemd/system/
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now lexnav-preview-deploy.timer
```

Der Dienst verwendet den vorhandenen GitHub-Zugang von `ubuntu` für
Git-Fetch und CI-Abfragen. Der aktive Commit und das Ergebnis der letzten
Auslieferung stehen in den folgenden Ausgaben.

```bash
systemctl list-timers --all lexnav-preview-deploy.timer
journalctl -u lexnav-preview-deploy.service -n 30 --no-pager
systemctl show lexnav-preview.service -p WorkingDirectory --value
curl -fsS https://preview.example.ts.net:8443/health
```

Zur Pause im Betriebs-Checkout `scripts/deploy-preview.sh --pause-auto`
ausführen. Der Befehl wartet auf ein laufendes Deployment. Ein manueller
Rücksprung per `scripts/deploy-preview.sh <sha>` setzt dieselbe Pause, wenn der
gewählte Commit den aktiven Stand nicht fortsetzt. Die Pause bleibt über
Neustarts hinweg in `~/.local/share/lexnav-preview/auto-deploy.paused`
gespeichert. `scripts/deploy-preview.sh --resume-auto` gibt die nächste
Timerprüfung frei. Für eine sofortige Prüfung zusätzlich
`sudo -n systemctl start lexnav-preview-deploy.service` ausführen.

Scheitert der Healthcheck nach dem Umschalten, stellt der Deploy-Befehl das
vorige Release wieder her. Nach einem erfolgreichen automatischen Rücksprung
legt er unter `~/.local/share/lexnav-preview/auto-deploy.blocked/` eine Datei
mit dem vollständigen SHA des gesperrten Kandidaten an. Im Journal steht
`Automatic preview deployment blocked for <sha> after rollback`. Solange
dieser SHA an der Spitze von `main` steht, meldet der Timer
`Skipping blocked preview commit <sha> after automatic rollback` und
überspringt den Dienstneustart. Ein anderer grüner SHA durchläuft den
regulären Rollout.

Nach Behebung der Ursache kann der Betrieb im festen Checkout mit
`scripts/deploy-preview.sh --resume-auto <sha>` genau diesen Kandidaten
wieder freigeben und eine etwaige globale Pause aufheben. Ohne SHA hebt
`--resume-auto` nur die globale Pause auf. Für eine sofortige Prüfung kann
der Betrieb den Deploy-Dienst wie oben starten. Der Timer prüft vor dem
erneuten Ausrollen CI und Branch-Spitze.

Scheitert die Wiederherstellung oder lässt sich die Sperrdatei nach dem
Rücksprung nicht anlegen, hält die Automatik bis zur manuellen Prüfung und
Wiederaufnahme an. Der unabhängige Ausfallalarm ist im
[eigenen Runbook](#ausfallalarm-für-die-tailnet-vorschau) beschrieben.

Neue Units und Skripte kommen ohne manuelles `git pull` auf den Server
(LAUNCH-PLAN W.7). Bei jeder Auslieferung installiert das Deploy-Skript alle
Paare `ops/preview/lexnav-preview-<name>.service[.in]` und `.timer` des
Release, auch neue, und aktiviert die Timer. In `.in`-Dateien wird `@SCRIPT@`
durch `backup-release/scripts/preview-<name>.py` oder `.sh` ersetzt. Das gilt
auch für `lexnav-preview-deploy.service` und `.timer`. Geänderte Dateien werden
vorab mit `systemd-analyze verify` geprüft und idempotent installiert. Im
Journal steht `Installed preview unit <datei>.`; unveränderte Units werden
nicht angefasst. Nach erfolgreicher automatischer Auslieferung setzt das Skript
den festen Betriebs-Checkout per `git merge --ff-only <sha>` auf den
ausgelieferten Commit, damit der nächste Lauf das neue Skript verwendet.

Die Unit-Installation läuft im selben Rücksprungfenster wie der Dienst-Wechsel.
Scheitert Prüfung, Installation oder Aktivierung eines Timers, stellt das Skript
die vorherigen Unit-Dateien und den Link `backup-release` wieder her, entfernt
neu angelegte Units, startet den vorigen Stand und sperrt den SHA wie oben
beschrieben. Lässt sich der Betriebs-Checkout nicht fortschreiben (z. B. wegen
lokaler Änderungen), pausiert die Automatik mit
`operating checkout could not be updated to <sha>`; nach manueller Klärung
`scripts/deploy-preview.sh --resume-auto`.

Der isolierte Nachweis für Rücksprung, SHA-Sperre, neuen grünen Kandidaten
und manuelle Freigabe läuft mit
`uv run --locked --extra web pytest -q tests/test_preview_deploy.py`.

### Kontodrosselung der Tailnet-Vorschau

Die Vorschau verwendet Tailscale Serve auf Port 8443 ohne Funnel. Serve
leitet auf den lokalen Webdienst weiter und ersetzt dabei
`X-Forwarded-For` mit der Quelladresse aus seiner Tailnet-Verbindung.
Geprüft für Serve 1.104.6.
[Tailscale-Quellcode der installierten Version](https://github.com/tailscale/tailscale/blob/3b273a64cef3fe6d3d495afae7bb6a553344ce64/ipn/ipnlocal/serve.go#L1144-L1152).

Die Vorschau-Unit aktiviert `LEXNAV_TAILSCALE_SERVE=1`. LexNav übernimmt
genau eine gültige Tailnet-Adresse aus diesem Header, wenn der direkte
Socket-Peer der IPv4-Loopback-Proxy ist. Bei fehlenden, mehrdeutigen oder
ungültigen Angaben zählt die Socket-Adresse. Der Webdienst bleibt an
IPv4-Loopback gebunden. Prozesse mit lokalem Zugriff auf den Backend-Port
gehören zur Vertrauensgrenze. Vor einer Änderung an Listener, Proxy-Kette
oder Serve-Konfiguration den Adressübergang erneut prüfen.

Vor der Korrektur zählte der Webdienst die Loopback-Adresse des Proxys.
Für weitergeleitete Tailnet-IPv6-Adressen verwendet er jetzt die volle
Adresse, weil mehrere Geräte im selben /64 liegen können. Gezählt wird
pro Quelladresse. IPv4 und IPv6 eines Geräts bilden eigene Schlüssel.
Das gemeinsame Passkey-Limit für Optionen und Verifikation bleibt bei
60 Anfragen pro Schlüssel und Stunde. Mit derselben Adresszuordnung
zählen auch die IP-basierten WebSocket-Limits.

Die Drosselgrenze nur in einer isolierten Umgebung mit temporären
Testdaten prüfen. Für LEX-43 liefen zwei getrennte Tailscale-Testknoten
über Serve 1.104.6 im HTTP-Modus und einen LexNav-Backend-Listener auf
IPv4-Loopback. Serve lieferte für beide Knoten jeweils genau deren eigene
Adresse. Beide erhielten je 60 erfolgreiche Passkey-Antworten und danach
HTTP 429, jeweils über IPv4 und über IPv6 im selben /64. Mitgelieferte
Adress-Header änderten den Schlüssel und die Drosselung nicht.

Die Regressionstests prüfen die beiden Budgets, den Socket-Peer und den
Proxy-Header. Für Betriebsnachweise nur Statuswerte und Zählerstände
festhalten. Die Freigabe weiterer Testpersonen erfolgt separat.

```bash
uv run --locked --extra web pytest -q tests/test_passkeys.py::test_tailnet_passkey_rate_limit_per_device tests/test_web.py::test_tailnet_client_key
```

### Freiwillige Fehlerberichte der Tailnet-Vorschau

Das Vorschau-Deployment setzt `LEXNAV_ERROR_REPORTS=1`. Im übrigen Webbetrieb
ist die Funktion standardmäßig abgeschaltet. Nach der Anmeldung erscheint bei
der ersten Nutzung eine freiwillige Abfrage. Die Wahl gilt für das Konto und
kann unter „Konto“ geändert werden. Bis zum Einschalten bleibt die Erfassung
aus. Beim Widerruf gilt die Einstellung sofort serverseitig, auch für bereits
offene WebSockets. Bei einem Browserfehler fragt der Browser die Einstellung
vor dem Versand erneut ab.

Die Betriebsansicht liegt unter
[Fehlerberichte der Vorschau](https://preview.example.ts.net:8443/ops/error-reports).
Der erste Aufruf verlangt eine separate Anmeldung. Der Benutzername lautet
`lexnav`. Das zufällige Passwort wird beim ersten Zugriff erzeugt und liegt in
`/var/lib/lexnav-preview/error-reports-password` mit Modus 0600. Zugriff hat
das Betriebspersonal mit Zugang zum Dienstkonto auf dem Vorschauhost. Lies das
Passwort dort in einer privaten Sitzung und verwende es im Anmeldedialog der
HTTPS-Ansicht. Zum Wechseln des Passworts entfernt der Betrieb die Datei auf
dem Host und ruft die Ansicht erneut auf. Die Ansicht ist nur lesbar und wird
vom Browser und von Proxys nicht zwischengespeichert.

Die separate Datenbank `/var/lib/lexnav-preview/error-reports.db` enthält
ausschließlich Zähler nach UTC-Tag, festem Fehlercode, Komponente und
Serverversion. Der Browser meldet unbehandelte JavaScript-Fehler und
Promise-Ablehnungen. Der Server zählt HTTP-Antworten ab 500 und unerwartete
WebSocket-RPC-Fehler bei gültiger Sitzung und aktivierter Einstellung. Die
Berichte enthalten keine Suchbegriffe, Dokumentinhalte, Kontokennungen,
Sitzungsdaten, IP-Adressen, vollständigen URLs, Fehlermeldungen oder Stacks.
Die Sitzung dient nur zur Prüfung der Zustimmung. Pro Konto, Fehlercode und
UTC-Tag werden bis zu 20 Ereignisse gezählt.

Die Ansicht zeigt den aktuellen UTC-Tag und die 13 vorausgehenden Tage. Der
Dienst löscht ältere Tage beim Start und anschließend stündlich. Die
Berichtsdatenbank und das Passwort sind vom Vorschau-Backup ausgenommen. Ein
Widerruf stoppt neue Berichte. Bereits gezählte Ereignisse bleiben bis zum
Ablauf ihrer Frist in den Tageszählern.

Ist die Zustimmung nicht prüfbar oder die Erfassung nicht verfügbar, entfällt
der Bericht. Browser und Server puffern keine Berichte zur späteren Zustellung.
Suche, Reader und Kontozugriff laufen weiter. Eine nicht lesbare Berichtsdatenbank
zeigt in der Betriebsansicht eine Meldung zur vorübergehenden Nichtverfügbarkeit.
Die Datenschutzerklärung folgt mit der gesonderten Freigabe.

### Sicherung und Restore der Tailnet-Vorschau

`lexnav-preview-backup.timer` läuft täglich um 03:30 UTC. Die SQLite-Backup-API
sichert `accounts.db`, vorhandene Nutzerdatenbanken und den gemeinsamen
Cache bei laufendem Dienst. Die Unit prüft jede Kopie und veröffentlicht
das fertige Archiv unter `/var/backups/lexnav-preview` (root:root, 0700).
Archivdateien haben Modus 0600. Nach einer erfolgreichen Sicherung werden
Archive ab 14 Tagen gelöscht. Ablage bleibt auf dem Host. Die Entscheidung
über eine externe Kopie fällt vor dem öffentlichen Betrieb.

```bash
sudo -n systemctl start lexnav-preview-backup.service
systemctl list-timers lexnav-preview-backup.timer --all
sudo -n journalctl -u lexnav-preview-backup.service -n 10 --no-pager
```

Als Dienstbenutzer ein Archiv in ein neues, nur für ihn zugängliches
Verzeichnis wiederherstellen. Das Skript meldet die Zahl der Datenbanken,
für die `PRAGMA integrity_check` erfolgreich war. Den Archivnamen durch den
Namen aus dem geprüften Sicherungslauf ersetzen. Das temporäre Verzeichnis
wird nach dem Test entfernt.

```bash
(
  set -euo pipefail
  umask 077
  restore_dir=$(mktemp -d)
  trap 'rm -rf -- "$restore_dir"' EXIT
  sudo -n cat -- /var/backups/lexnav-preview/lexnav-YYYYMMDDTHHMMSSZ.tar.gz |
    /usr/bin/python3 -I /home/ubuntu/.local/share/lexnav-preview/backup-release/scripts/preview-backup.py \
      restore - "$restore_dir"
)
```

### Speicherreserve der Tailnet-Vorschau

`lexnav-preview-storage.timer` startet alle sechs Stunden (00:15, 06:15, 12:15,
18:15 UTC) `lexnav-preview-storage.service`. Der Dienst läuft schreibgeschützt
und ohne Netz und führt `scripts/preview-storage.py` aus. Das Skript misst mit
`statvfs` den freien Platz der Dateisysteme für App-Daten
(`/var/lib/lexnav-preview`), Sicherungen (`/var/backups/lexnav-preview`) und
Releases (`~/.local/share/lexnav-preview/releases`). Es schreibt nichts und
löscht nichts. Der Auslieferungsdienst installiert Dienst und Timer mit der
Sicherung. Meldeort ist das systemd-Journal des Dienstes; ein Zustand außer `OK`
beendet den Dienst mit Fehlercode und erscheint in `systemctl --failed`. Die
Zeile enthält nur Pfadnamen, freie MiB und Prozent.

| Zustand | Bedingung (je Dateisystem) | Exitcode |
| --- | --- | --- |
| `OK` | frei ≥ 3 GiB und ≥ 12 % | 0 |
| `WARN` | frei < 3 GiB oder < 12 % | 1 |
| `CRIT` | frei < 1,5 GiB oder < 6 % | 2 |
| `UNKNOWN` | Pfad oder Messwert nicht lesbar | 3 |

Begründung der Grenzen: Ein Release-Bau braucht etwa 1 GiB Arbeitsplatz, jedes
behaltene Release rund 0,2 GiB (drei Releases ≈ 0,6 GiB), und Sicherung sowie
SQLite-Kopie brauchen etwa das Doppelte der größten Datenbank (heute 17 MB).
3 GiB lassen einen Bau samt Sicherung mit Reserve zu; 1,5 GiB ist die
Untergrenze für einen einzelnen Bau. Die Prozentgrenzen fangen kleine
Datenträger ab. Bei mehreren Messwerten gilt der schlechteste, wobei `CRIT` vor
`UNKNOWN` vor `WARN` steht.

Vorgehen bei `WARN`: innerhalb eines Werktags Platz schaffen (Journal mit
`journalctl --vacuum-size=500M`, Docker-Reste, `/tmp`, Releases außer den
behaltenen). Bei `CRIT` sofort handeln und die Auslieferung nicht anstoßen,
bevor wieder Platz frei ist. Sicherungen nicht von Hand löschen; die
Aufbewahrung räumt der Sicherungsdienst. Bei `UNKNOWN` Pfad und Rechte prüfen.

```bash
python3 -I ~/.local/share/lexnav-preview/backup-release/scripts/preview-storage.py \
  --releases ~/.local/share/lexnav-preview/releases   # Backups: sudo -n davor
sudo -n systemctl start lexnav-preview-storage.service
sudo -n journalctl -u lexnav-preview-storage.service -n 5 --no-pager
systemctl list-timers lexnav-preview-storage.timer --all
uv run --locked --extra web pytest -q tests/test_preview_storage.py
```

Die Tests ersetzen `statvfs` durch Testwerte für ausreichende, knappe und
kritische Reserve sowie für einen fehlenden Pfad. Sie füllen keinen Datenträger.

### Wochenwartung des Speichers der Tailnet-Vorschau

Die [Speicherreserve-Prüfung](#speicherreserve-der-tailnet-vorschau) meldet nur.
`lexnav-preview-cleanup.timer` startet sonntags 03:30 UTC
`lexnav-preview-cleanup.service` (Benutzer `ubuntu`, `ProtectSystem=strict`,
beschreibbar nur `/tmp` und das Vorschau-Verzeichnis, ohne Netz) und führt
`scripts/preview-cleanup.py` aus. Der Dienst überspringt den Lauf, solange eine
Auslieferung die `deploy.lock` hält. Die Auslieferung installiert Dienst und Timer.

Entfernt wird ausschließlich LexNav-Eigenes:

| Ziel | Regel |
| --- | --- |
| `/tmp/lexnav-*` | eigener Benutzer, älter als 24 h (`--min-age-hours`), Symlinks werden gelöscht, nie verfolgt |
| `~/.local/share/lexnav-preview/.deploy.*` | liegengebliebene Auslieferungs-Arbeitsverzeichnisse, älter als 24 h |
| `releases/<40-Hex-SHA>` | alles außer den drei jüngsten und dem Ziel von `backup-release` |
| Docker | beendete Container und ungenutzte Images, deren Name mit `lexnav` beginnt |

Alles andere (andere Präfixe, fremde Docker-Objekte, Daten, Sicherungen, Journal)
bleibt unberührt. Ist Docker nicht erreichbar, steht `docker=skipped` im Journal.

Journal (`journalctl -u lexnav-preview-cleanup.service`): eine Kopfzeile
`storage-cleanup before=X% after=Y% limit=75% removed=N freed=M MiB`, dann je
entferntem Eintrag eine Zeile (Art, Name, Größe), keine Inhalte. Liegt die
Belegung des Wurzeldateisystems nach dem Aufräumen über 75 %, folgt eine
Zeile `WARNING` (Journal-Priorität warning) und der Dienst endet mit Exitcode 1;
er erscheint in `systemctl --failed` und im Tagesbericht. Dann von Hand Platz
schaffen (Journal `--vacuum-size`, große fremde Arbeitsverzeichnisse prüfen),
fremde Dateien nur nach Rücksprache mit dem Eigentümer.

```bash
python3 -I ~/.local/share/lexnav-preview/backup-release/scripts/preview-cleanup.py --dry-run
sudo -n systemctl start lexnav-preview-cleanup.service
sudo -n journalctl -u lexnav-preview-cleanup.service -n 20 --no-pager
systemctl list-timers lexnav-preview-cleanup.timer --all
uv run --locked --extra web pytest -q tests/test_preview_cleanup.py
```

Die Tests legen in einem isolierten Verzeichnis LexNav-Reste neben fremden
Dateien, Look-alikes, einem Symlink nach außen und einem festgehaltenen Release
an und belegen, dass nur die LexNav-Reste verschwinden. Ein Fake-`docker`
belegt dasselbe für Container und Images.

### Zertifikatsablauf der Tailnet-Vorschau

`lexnav-preview-cert.timer` startet alle sechs Stunden (00:45, 06:45, 12:45,
18:45 UTC) `lexnav-preview-cert.service`. Der Dienst läuft schreibgeschützt und
führt `scripts/preview-cert.py` aus. Das Skript baut zur tatsächlich
ausgelieferten Adresse (`https://preview.example.ts.net:8443`) einen TLS-
Handshake auf, prüft Vertrauenskette und Hostnamen mit dem Systemspeicher und
liest das Ablaufdatum des ausgelieferten Zertifikats. Es sendet keine HTTP-
Anfrage, ändert keine TLS-Konfiguration und liest keine Schlüssel. Der
Auslieferungsdienst installiert Dienst und Timer zusammen mit der Sicherung.
Meldeort ist das systemd-Journal des Dienstes; ein Zustand außer `OK` beendet
den Dienst mit Fehlercode und erscheint in `systemctl --failed`. Die Zeile
enthält nur Hostname, Ablaufdatum und Resttage. Der unabhängige
Erreichbarkeitsalarm bleibt bei [LEX-32](/LEX/issues/LEX-32).

| Zustand | Bedingung | Exitcode |
| --- | --- | --- |
| `OK` | gültige Kette und Hostname, Rest ≥ 14 Tage | 0 |
| `WARN` | Rest < 14 Tage | 1 |
| `CRIT` | Rest < 5 Tage, abgelaufen, Kette nicht vertrauenswürdig oder Hostname passt nicht | 2 |
| `UNKNOWN` | Endpunkt nicht erreichbar oder keine HTTPS-Adresse | 3 |

Begründung der Warnfrist: Tailscale-Zertifikate sind Let's-Encrypt-Zertifikate
mit 90 Tagen Laufzeit, `tailscaled` erneuert sie rund 30 Tage vor Ablauf. Bei
weniger als 14 Tagen Rest ist die Erneuerung seit über zwei Wochen
fehlgeschlagen. Das lässt noch zwei Prüfwochen für die Behebung. Unter 5 Tagen
bleibt kein Wochenende mehr Puffer. Bei sechsstündigem Takt wird ein Problem
spätestens nach einem Tag gemeldet.

Vorgehen bei `WARN`: innerhalb eines Werktags `tailscale status`,
`journalctl -u tailscaled` und `tailscale serve status` prüfen (HTTPS-
Zertifikate in der Tailnet-Admin-Konsole aktiviert, Serve aktiv, Host online).
Bei `CRIT` sofort handeln, da Browser die Vorschau bald oder bereits ablehnen.
Bei `UNKNOWN` zuerst `/health` und `lexnav-preview.service` prüfen. Danach den
Dienst erneut starten und das Ergebnis im Journal bestätigen.

```bash
python3 -I ~/.local/share/lexnav-preview/backup-release/scripts/preview-cert.py
sudo -n systemctl start lexnav-preview-cert.service
sudo -n journalctl -u lexnav-preview-cert.service -n 5 --no-pager
systemctl list-timers lexnav-preview-cert.timer --all
uv run --locked --extra web pytest -q tests/test_preview_cert.py
```

Die Tests starten lokale TLS-Server mit eigener Test-CA für gültiges
Zertifikat, nahen und überschrittenen Ablauf, falschen Hostnamen, fremde Kette
und nicht erreichbaren Port. Sie berühren die aktive TLS-Konfiguration nicht.

### Wiederherstellungsprobe im Browser

`pnpm test:restore` (siehe `AGENTS.md`) prüft, dass wiederhergestellte Daten in
der laufenden App nutzbar sind. Ablauf: Quellinstanz mit eigenem Datenverzeichnis
und zwei synthetischen Konten (`lexnav-restore-<a|b>-<kennung>@example.invalid`),
Passkey-Einladung, je zwei Projekte im Browser anlegen, `preview-backup.py backup`,
Quellinstanz stoppen, `preview-backup.py restore` in ein neues Verzeichnis
(`integrity_check`), frische Instanz auf neuem Port starten, beide Konten mit dem
gesicherten Passkey anmelden und die Projektliste prüfen. Jedes Konto muss
genau seine zwei Projekte sehen und keines des anderen Kontos.

Prüfbeleg ist die Ausgabe mit den `OK`-Zeilen (Datenbankzahl, Konten, Projektnamen)
samt Bildern der beiden Anmeldungen. Es werden nur Wegwerfdaten in `/tmp`
verwendet; das Skript löscht sie am Ende. Die Live-Daten der Vorschau und das
Verzeichnis unter `/var/backups` bleiben unberührt. Headless-Chromium mit
virtuellem Authenticator; ein echtes Gerät ist dafür nicht nötig.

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

## Tägliche Sicherung und Wiederherstellung mit Docker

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

### Inhaltsfreie Betriebslogs der Tailnet-Vorschau

Stand der aktiven Vorschau (geprüft am 2026-11-26, [LEX-37](/LEX/issues/LEX-37)):

- **Wege der Logs.** `lexnav-preview.service` schreibt auf stderr ins
  systemd-Journal (`LEXNAV_LOG=WARNING`, dazu die Zähler von
  `LEXNAV_CACHE_LOG_INTERVAL` und `LEXNAV_SOURCE_LOG_INTERVAL`). Uvicorn-Zugriffslogs
  und Tracebacks sind abgeschaltet. Tailscale Serve ist der Proxy und schreibt
  nur Verbindungsmeldungen von `tailscaled` ins Journal (keine Pfade, keine Inhalte).
  `ForwardToSyslog=yes` leitet das Journal zusätzlich an rsyslog (`/var/log/syslog`) weiter.
- **Feste Einträge.** `HTTP-Anfrage fehlgeschlagen` (HTTP 5xx),
  `rpc_error error_type=<Klasse> source=<Quelle|->` (jeder fehlgeschlagene RPC-Aufruf,
  ohne Meldungstext, Anfragedaten oder Traceback) und
  `<host> (<Quelle>) nicht erreichbar: <Ausnahmeklasse|HTTP-Status>`.
- **Rotation und Aufbewahrung.** Journal: `MaxRetentionSec=30day` und `MaxFileSec=1week`
  ([ops/preview/journald-lexnav.conf](../ops/preview/journald-lexnav.conf), installiert
  von `scripts/deploy-preview.sh` nach `/etc/systemd/journald.conf.d/zz-lexnav-retention.conf`;
  das Skript bricht ab, wenn `systemd-analyze cat-config systemd/journald.conf` den Wert
  nicht zeigt). journald löscht nur ganze archivierte Dateien; die wöchentliche
  Rotation (`MaxFileSec`) begrenzt die tatsächliche Obergrenze auf 30 Tage + 1 Woche
  (37 Tage). Ohne sie bliebe die aktive Datei bis zu einem Monat offen. Zusätzlich gilt die Größengrenze des journald-Standards (`SystemMaxUse`
  10 % des Dateisystems, `SystemKeepFree` 15 %). 30 Tage genügen, um Ausfälle und
  Fehlerhäufungen eines Monats nachzuvollziehen; die Logs sind inhaltsfrei und
  sollen nicht länger liegen als dafür nötig. rsyslog-Kopie (`ForwardToSyslog=yes`
  ist Systemvorgabe): `logrotate` wöchentlich, vier Rotationen, komprimiert
  (`/etc/logrotate.d/rsyslog`), also höchstens 35 Tage; die Gesamtobergrenze beträgt 37 Tage. Prüfen:
  `systemd-analyze cat-config systemd/journald.conf | grep MaxRetentionSec` und
  `sudo -n journalctl --header | grep -i 'head realtime'` (ältester Eintrag).
- **Betriebszugriff.** Nur per SSH über das Tailnet als `ubuntu` (Gruppe `adm`):
  `sudo -n journalctl -u lexnav-preview -u tailscaled --no-pager` und
  `/var/log/syslog*`. Ein anderer Weg ist nicht eingerichtet.
- **Abnahme.** `cd apps/desktop && pnpm test:logs` startet eine isolierte Instanz mit
  INFO-Logging und Wegwerfkonto (Passkey), durchläuft Suche und Dokumentöffnung und löst
  HTTP-, RPC- und Quellenfehler aus. Der Lauf scheitert, wenn Suchbegriffe, Fehlertexte,
  Adresse, Einladungstoken oder Anmeldebegriffe im Log stehen oder wenn feste Fehlercodes
  und Quellenstatus fehlen. Der Proxy ist im isolierten Lauf nicht dabei; seine Meldungen
  wurden am Live-Journal geprüft. Reale Konten und Verlaufsdaten bleiben unberührt.

### Cache-Trefferquote der Tailnet-Vorschau

`LEXNAV_CACHE_LOG_INTERVAL=60` schreibt alle 60 Sekunden eine Zeile
`cache_stats` in das Journal von `lexnav-preview.service`. Der Wert bezeichnet
Sekunden. `0` (Standard) deaktiviert die Ausgabe. Die Vorschau aktiviert nur
den Cache-Logger auf `INFO` und behält für das allgemeine Log `WARNING` bei.

```bash
journalctl -u lexnav-preview.service --grep='cache_stats interval_seconds=' --no-pager -n 5
```

Die Zähler summieren die Lookups der gemeinsamen SQLite-Cachetabelle über
Gast- und Kontoverbindungen seit dem Prozessstart. `hits` zählt gelieferte
Einträge, `misses` fehlende Schlüssel und `stale` vorhandene Einträge, deren
Alter die für den Abruf geltende Frist überschreitet. Ein abgelaufener Eintrag
gilt für die Quote als Fehlschlag. Die Trefferquote ist
`hits / (hits + misses + stale)`. Bei null Lookups steht `hit_rate=n/a`.
Ein kalter Dokumentabruf kann mehrere Lookups auslösen, etwa vor und nach
einem Lock. Andere SQLite-Tabellen und der Reader-Speicher je Verbindung
fließen nicht in die Zähler ein. Ein Neustart setzt die Zähler zurück.
Gespeicherte Cache-Einträge bleiben dabei auf der Festplatte erhalten.

Die Zeile enthält ausschließlich aggregierte Werte und das Messintervall.
Suchbegriffe, Dokumentkennungen, Inhalte und Kontokennungen fehlen. Zugriff
auf das Journal haben die über Hostrechte berechtigten Betriebskonten.
Die Cache-Zahlen sind nur im Journal abrufbar. Die Vorschau hat `/metrics`
deaktiviert und die WebSocket-Operation `sources` liefert den Quellenstatus.

### Quellenlast und Quellenfehler der Tailnet-Vorschau

Auf dem Vorschauhost liest der Betrieb mit einem für das systemd-Journal
berechtigten Konto (etwa `ubuntu`) die Zeilen `source_stats`. Das Deployment
setzt `LEXNAV_SOURCE_LOG_INTERVAL=60`. Jede Zeile enthält eine JSON-Messung
für RIS, Findok, EUR-Lex und Parlament. `0` deaktiviert die Ausgabe und ist
außerhalb der Vorschau der Standard. `/metrics` bleibt in der Vorschau deaktiviert.

```bash
invocation=$(systemctl show lexnav-preview.service -p InvocationID --value)
journalctl -u lexnav-preview.service "_SYSTEMD_INVOCATION_ID=$invocation" \
  --grep='source_stats ' --utc -o short-iso --no-pager -n 5
```

| Feld | Bedeutung |
| --- | --- |
| `requests` | HTTP-Versuche an die Quelle einschließlich Wiederholungen. Cache-Treffer lösen keinen Quellenabruf aus. |
| `retries` | Wiederholungen nach HTTP 429 oder 503. |
| `failures` | Abrufe, die wegen eines Transportfehlers oder mit HTTP 429, 502, 503 oder 504 endgültig fehlschlagen. Erschöpfte Wiederholungen zählen als ein Fehlschlag. |
| `down` | Mindestens ein Host der Quelle meldete in den letzten zwei Minuten einen solchen Fehlschlag und hat sich seither noch nicht erholt. |

Die Zähler summieren alle Hostnamen der jeweiligen Quelle seit Prozessstart.
Die Zeilen enthalten Quellennamen, Zähler und Status. Direkt nach dem Start
stehen die Zähler auf null. `down=false` bedeutet auch dann keinen gemeldeten
Ausfall, wenn die Quelle bisher unbenutzt ist oder das Fehlerfenster ablief.
`/health` zeigt unter `sources_down` die aktuell als ausgefallen erkannten
Quellen.

Ziehe für jedes Zählerfeld den älteren vom neueren Wert derselben Quelle und
derselben systemd-Invocation ab. Steigt `requests` zwischen zwei 60 Sekunden
auseinanderliegenden Messungen von 120 auf 150, waren es 30 HTTP-Versuche
im Intervall, im Mittel 0,5 pro Sekunde. Verwende den tatsächlichen Abstand der
Journalzeitstempel. Prozessneustarts und Deployments setzen die Zähler zurück.
Bei einer neuen Invocation beginne mit dem ersten Messpunkt des neuen Laufs.
Berechne bei einem laufübergreifenden Zeitraum die Differenzen je Lauf separat
und markiere nicht gemessene Abschnitte rund um den Neustart als Lücke.

Steigen `retries` oder `failures`, vergleiche die vier Quellen im selben
Zeitfenster und prüfe `down` sowie `/health`. Bei der betroffenen Quelle helfen
die Warnungen von `ris_core.net` im selben Journal, etwa HTTP 503 oder ein
Verbindungsfehler. Beobachte nach einer erfolgreichen Abfrage den nächsten
Messpunkt. `down` wechselt nach Erholung auf `false`, der kumulierte Fehlerzähler
bleibt erhalten. Der isolierte Test stellt Findok auf HTTP 503 und zurück
und prüft dabei alle vier Quellen.

```bash
uv run --locked --extra web pytest -q tests/test_web.py::test_preview_source_counters_isolate_failure_and_recovery
curl -sS -o /dev/null -w '%{http_code}\n' https://preview.example.ts.net:8443/metrics
```

Die zweite Prüfung ergibt über die Vorschau-Adresse HTTP 404.

### Ausfallalarm für die Tailnet-Vorschau

Führe `ops/probe.sh` regelmäßig von einem freigegebenen Tailnet-Rechner
außerhalb des Vorschauhosts aus. Setze `LEXNAV_HEALTH_URL` auf
`https://preview.example.ts.net:8443/health`, `LEXNAV_ALERT_URL` auf den
freigegebenen internen Webhook und `LEXNAV_ALERT_STATE` auf eine Datei in einem
privaten, dauerhaft beschreibbaren Verzeichnis des Prüfbenutzers. Der Empfänger
muss auch bei Ausfall des Vorschauhosts vom Prüfpunkt erreichbar sein.
Hinterlege die Webhook-Adresse in der geschützten Umgebung des Prüfprozesses.
Verwende je Prüfziel eine eigene Statusdatei. Für ein isoliertes HTTPS-Testziel
mit eigener CA kann `CURL_CA_BUNDLE` das CA-Zertifikat vorgeben.

Prüfe vom vorgesehenen Rechner zuerst DNS, TLS und die normale Antwort:

```bash
curl -fsS --max-time 5 https://preview.example.ts.net:8443/health | jq -e '.ok == true'
```

Die Probe sendet beim ersten fehlgeschlagenen Healthcheck
`{"status":"down"}` und nach der ersten erfolgreichen Folgeprüfung
`{"status":"up"}`. Sie speichert den Wechsel nach einer HTTP-2xx-Antwort des
Empfängers. Wiederholte Prüfungen desselben bestätigten Zustands unterdrückt
die Statusdatei. Bleibt der neue Zustand bestehen, versucht die Probe eine
unbestätigte Zustellung beim nächsten Lauf erneut. Bei verlorener HTTP-Antwort
kann ein Empfänger dieselbe Meldung erneut erhalten.

Ein Ausfall des Vorschauhosts führt am unabhängigen Prüfpunkt zu einem
fehlgeschlagenen HTTPS-Abruf. Auch DNS-, TLS- und Tailnet-Verbindungsfehler
führen zu `down`. Die Meldung beschreibt die Erreichbarkeit aus Sicht des
Prüfpunkts. Ausfälle des Prüfrechners oder Alarmwegs brauchen eine eigene
Überwachung. Kurze Ausfälle zwischen zwei Prüfungen können unentdeckt bleiben.
Quellenausfälle bei weiterhin erfolgreichem `/health` sind separat über
`sources_down` sichtbar.

Teste Ausfall und Erholung gegen ein isoliertes Ziel mit eigener Statusdatei.
Prüfe je eine bestätigte Meldung am Empfänger und wiederhole die Probe in
beiden Zuständen, um die Unterdrückung weiterer Meldungen nachzuweisen.
Der lokale Regressionstest nutzt zwei getrennte Loopback-Listener als
Testziel und Empfänger. Er prüft zusätzlich, dass ein Redirect die Zustellung
nicht bestätigt und das Skript sie beim nächsten Lauf erneut versucht.

### Schnittstellen-Wächter für die Rechtsquellen

Der GitHub-Workflow `interface-watch` prüft täglich RIS, Findok, EUR-Lex und
das Parlament. Eine fehlgeschlagene Prüfung öffnet oder kommentiert ein Issue
mit dem Label `interface-watch` im privaten Repository. Die Meldung enthält
einen Link zum Lauf. Suchbegriffe, Dokumentinhalte und Testausgaben bleiben
aus dem Issue.

Für eine Alarmprobe den vorhandenen Workflow mit einer URL starten, die
gezielt HTTP 404 liefert. Im Lauf die fehlgeschlagene Canary und im Issue die
Zustellung belegen. Anschließend den Workflow mit der Standard-Canary starten
und den erfolgreichen Folgelauf dokumentieren. Der Workflow alarmiert bei
einem Fehlschlag. Die Erholung ist am erfolgreichen Lauf erkennbar.

```bash
gh workflow run interface-watch.yml --ref main -f canary_url=https://data.bka.gv.at/ris/api/v2.6/kaputt
gh workflow run interface-watch.yml --ref main
```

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
### Lokaler Wächter der Tailnet-Vorschau

`lexnav-preview-watchdog.timer` startet zwei Minuten nach dem Boot und eine
Minute nach jedem abgeschlossenen Lauf `scripts/preview-watchdog.sh check`
([LEX-51](/LEX/issues/LEX-51)). Das Skript fragt
`http://127.0.0.1:18711/health` ab und erwartet `ok: true`. Es prüft bei
Misserfolg zweimal im Abstand von 5 Sekunden. Bleibt `/health` aus, startet es
`lexnav-preview.service` neu, wartet bis zu 30 Sekunden auf eine gesunde
Antwort und wiederholt den Neustart höchstens zweimal. Läuft gerade ein
Deployment (`deploy.lock` gehalten), greift der Wächter nicht ein. Der Dienst
läuft als root, damit `systemctl restart` ohne Passwort funktioniert.
`scripts/deploy-preview.sh` installiert und aktiviert Units und Timer; die
Skriptpfade zeigen auf den aktiven Release.

Das Journal des Dienstes `lexnav-preview-watchdog.service` enthält nur
inhaltsfreie Zeilen ohne Suchbegriffe oder Nutzerdaten:

```text
lexnav-watchdog event=outage result=recovered attempts=1
lexnav-watchdog event=outage result=failed attempts=2
lexnav-watchdog event=skipped reason=deploy
```

`attempts` zählt die Neustarts. Gesunde Läufe schreiben nichts
(`LEXNAV_WATCHDOG_LOG_OK=1` aktiviert eine Zeile je Prüfung). Bei `failed`
endet der Lauf mit Fehlercode und der Dienst steht in `systemctl --failed`.

Ausfälle der letzten 24 Stunden für den Tagesbericht:

```bash
scripts/preview-watchdog.sh report
```

Die Ausgabe zeigt die Journalzeilen mit Zeitstempel und am Ende
`Ausfaelle: <Anzahl>, davon nicht behoben: <Anzahl>`. Ohne Ausfall steht dort
`Keine Ausfaelle seit '24 hours ago'.` Das Journal braucht Leserechte
(Gruppe `systemd-journal` oder `sudo -n`). `LEXNAV_WATCHDOG_SINCE` ändert den
Zeitraum.

Konfiguration über Umgebungsvariablen, bei Bedarf per Drop-in
(`systemctl edit lexnav-preview-watchdog.service`): `LEXNAV_WATCHDOG_URL`,
`LEXNAV_WATCHDOG_SERVICE`, `LEXNAV_WATCHDOG_CHECKS`,
`LEXNAV_WATCHDOG_CHECK_DELAY`, `LEXNAV_WATCHDOG_RESTARTS`,
`LEXNAV_WATCHDOG_RECOVERY_WAIT`, `LEXNAV_WATCHDOG_LOCK`.

Isolierte Probe ohne Eingriff in die echte Vorschau: ein Wegwerf-Dienst
(`python3 -m http.server` mit einer `health`-Datei) wird gestoppt und der
Wächter per `systemd-run --wait --unit=lexnav-wdtest-watchdog` mit
`LEXNAV_WATCHDOG_URL` und `LEXNAV_WATCHDOG_SERVICE` auf diesen Dienst
gerichtet. Erwartet werden Neustart, `result=recovered attempts=1` im Journal
und eine gesunde Antwort danach. `tests/test_preview_watchdog.py` deckt
Neustart, Misserfolg, Deployment-Sperre und den Bericht ab. Der Wächter
erkennt keinen Ausfall des ganzen Hosts oder des Tailnet-Zugangs. Dafür bleibt
der [unabhängige Alarm](#ausfallalarm-für-die-tailnet-vorschau) (LEX-32)
zuständig.

