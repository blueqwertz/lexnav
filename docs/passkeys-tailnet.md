# LexNav-Passkeys im Tailnet

Die Vorschau läuft als systemd-Dienst `lexnav-preview.service` auf
`127.0.0.1:18711`. Tailscale Serve stellt sie unter
`https://preview.example.ts.net:8443` innerhalb des Tailnets bereit. Für den
Dienst gelten diese Einstellungen:

```ini
Environment=LEXNAV_ACCOUNT_ORIGIN=https://preview.example.ts.net:8443
Environment=LEXNAV_PASSKEY_RP_ID=preview.example.ts.net
Environment=LEXNAV_SMTP_HOST=
```

Die Origin enthält den Port. Die RP-ID ist der Hostname. Der Dienst verwendet
weiterhin `/var/lib/lexnav-preview` für Konto- und Nutzerdaten.

## Einladung und Wiederherstellung

Auf dem Server als `ubuntu` ausführen. Die Befehle ermitteln den aktuell
laufenden Python-Stand anhand der systemd-Unit:

```bash
release=$(systemctl show lexnav-preview.service -p WorkingDirectory --value)
export LEXNAV_DATA_DIR=/var/lib/lexnav-preview
export LEXNAV_ACCOUNT_ORIGIN=https://preview.example.ts.net:8443
export LEXNAV_PASSKEY_RP_ID=preview.example.ts.net
export LEXNAV_SMTP_HOST=
"$release/.venv/bin/python" -m ris_core.passkeys invite person@example.org --minutes 30
"$release/.venv/bin/python" -m ris_core.passkeys recover person@example.org --minutes 30
```

Den erzeugten Link vertraulich an die vorgesehene Person übermitteln. Der
vollständige Link enthält ein Fragment nach `#`. Die Einladung erstellt das
Konto erst nach Zustimmung und erfolgreicher Passkey-Registrierung.
Wiederherstellung fügt einem vorhandenen Konto einen Passkey hinzu. Bereits
registrierte Passkeys funktionieren weiter. Beide Links laufen standardmäßig
nach 30 Minuten ab und sind nach Erfolg verbraucht. Pro Konto lassen sich unter
**Konto → Weiteren Passkey hinzufügen** weitere Passkeys registrieren.

## Abnahme durch Tim

1. Auf dem iPhone Tailscale verbinden und den Einladungslink in Safari öffnen.
   Zustimmung bestätigen und den Passkey mit Face ID, Touch ID oder Gerätecode
   anlegen. Danach unter **Konto** abmelden und erneut mit Passkey anmelden.
2. In Safari die Startseite über **Teilen → Zum Home-Bildschirm** installieren.
   LexNav über das Symbol starten und den Login innerhalb der Web-App prüfen.
   Safari und die installierte Web-App können getrennte Sitzungen haben.
3. Auf dem Mac Tailscale verbinden und die exakte URL in Chrome öffnen. Mit einem
   synchronisierten Passkey anmelden oder beim Passkey-Dialog ein anderes Gerät
   wählen. Für einen zusätzlichen Passkey einen anderen verfügbaren
   Passkey-Anbieter oder Sicherheitsschlüssel verwenden.
4. Im Konto den JSON-Export und an einem Testkonto die bestätigte Löschung
   prüfen. Die serverseitige Sitzung endet nach 30 Tagen Inaktivität.

## Release und Rollback

Die Vorschau verwendet versionierte Releases unter
`/home/ubuntu/.local/share/lexnav-preview/releases/` und ein systemd-Drop-in
pro Release. Ein Release enthält den Git-Stand, die gesperrten Python-Pakete und
das gebaute Web-Frontend. Die Prüfungen laufen mit `uv run --locked pytest`,
`pnpm typecheck` und `pnpm test:renderer` im Desktop-Verzeichnis sowie einem
Browser-Smoke-Test an der Tailscale-Origin.

Für den Rollback das Drop-in gezielt deaktivieren und die vorherige
Release-Unit neu starten:

```bash
sudo mv /etc/systemd/system/lexnav-preview.service.d/release-lex15.conf \
  /etc/systemd/system/lexnav-preview.service.d/release-lex15.conf.disabled
sudo systemctl daemon-reload
sudo systemctl restart lexnav-preview.service
curl -fsS https://preview.example.ts.net:8443/health
```

Die SQLite-Erweiterungen sind additiv. Die Datenbank bleibt beim Rollback
erhalten, damit neu erstellte Konten, Passkeys und Nutzerdaten bei einer
erneuten Aktivierung verfügbar sind.

Beim Wechsel auf eine eigene Domain müssen registrierte Nutzer einen neuen
Passkey für die neue RP-ID anlegen. Für den späteren öffentlichen Betrieb
einen sechsstelligen E-Mail-Code als Alternative für die iPhone-PWA vorsehen.
