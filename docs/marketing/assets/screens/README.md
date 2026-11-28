# Demo-Screenshots (Schritt 5.3)

20 Bilder: Suche, Reader, Fassungsvergleich, Markierung, Hilfe × hell/dunkel × Handy (390 × 844)
und Desktop (1440 × 900), WebP (Qualität 90). Dateiname: `lexnav-<ansicht>-<mobil|desktop>-<light|dark>-<breite>x<höhe>.webp`.

**Nicht von Hand bearbeiten.** Erzeugen (nach `pnpm build:web`, Headless-Chromium):

```bash
cd apps/desktop
pnpm exec playwright install chromium
pnpm screens
```

Der Lauf startet `tests/browser_screens_server.py`: isolierte Instanz ohne Netzzugriff, § 1 MRG mit den
echten Fassungen aus `tests/fixtures/compare`, Wegwerfkonten (`@example.invalid`) mit virtuellem
Passkey. Es erscheinen keine echten Nutzerdaten. `LEXNAV_TEST_SCREENSHOTS` ändert das Ausgabeverzeichnis.

Gezeigt wird nur § 1 MRG (Texte aus dem RIS, CC BY 4.0, Quelle steht im Bild). Das 60-Sekunden-Video
(👤) fehlt noch.
