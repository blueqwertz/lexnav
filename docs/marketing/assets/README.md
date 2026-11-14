# Logo und Icons (v4)

Geometrisches § aus drei Ellipsen, 18° kursiv, der Ring durch einen Schrägstrich (`/`)
geschnitten. Herleitung: [../icon/ANALYSE.md](../icon/ANALYSE.md).

**Nicht von Hand bearbeiten.** Alles hier wird erzeugt mit:

```bash
python3 docs/marketing/icon/export_assets.py
```

Die Form steckt in `docs/marketing/icon/paragraph_mark.py`. Das Skript braucht macOS, Google
Chrome, `iconutil` und Pillow. Es ersetzt auch `apps/desktop/build/icon.png`, `icon.icns` und
`icon.ico`.

## Farben

| Name | Hex | Einsatz |
|---|---|---|
| Graphit | `#1C1C1E` | Bildmarke auf hellem Grund, App-Kachel |
| Papier | `#ECE9E3` | Hintergrund hell, Bildmarke auf dunklem Grund |
| Bernstein | `#F2A93B` | nur der Schrägstrich (Akzent) |

## Dateien

### `logo/`: Bildmarke, transparent, eng beschnitten

| Datei | Wann |
|---|---|
| `logo-mark.svg` / `@2x.png` | Standard auf hellem Grund |
| `logo-mark-inverse.svg` / `@2x.png` | auf dunklem Grund |
| `logo-mark-black.svg` / `@2x.png` | einfarbig: Druck, Briefpapier, Fax |
| `logo-mark-white.svg` / `@2x.png` | einfarbig auf Fotos und Farbflächen |

Der Schrägstrich ist ein echter Ausschnitt, auf jedem Untergrund scheint der Grund durch.
Mindestgröße mit Bernstein-Strich: 48 px Höhe. Darunter die einfarbige Variante nehmen.

### `app-icon/`

| Datei | Wofür |
|---|---|
| `icon.icns` | macOS-App (16–1024 px; 16/32 ohne Bernstein, breiterer Schnitt) |
| `icon.ico` | Windows-App und Installer (16, 24, 32, 48, 64, 128, 256) |
| `icon-macos-1024.png`, `icon-macos.svg` | Vorlage im Apple-Raster (Kachel 824, Radius 185, Schatten) |
| `icon-windows-256.png`, `icon-windows.svg` | Windows-Variante (fast randlos, ohne Schatten) |

### `web/`: Landingpage (Schritt 5.2) und Paddle (Schritt 3.1)

| Datei | Wofür |
|---|---|
| `favicon.svg`, `favicon.ico`, `favicon-16.png`, `favicon-32.png` | Browser-Tab |
| `apple-touch-icon.png` (180) | iPhone/iPad „Zum Home-Bildschirm“ |
| `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `site.webmanifest` | Android/PWA |
| `og-image.png` (1200×630) | Vorschau beim Teilen (WhatsApp, LinkedIn, Slack) |
| `icon-512.png` | **Paddle-Checkout-Logo** |

Einbinden im `<head>`:

```html
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta property="og:image" content="https://<domain>/og-image.png">
```

## Offen

- `site.webmanifest` enthält den Platzhalter „RIS Navigator“. Ersetzen, sobald der Name (E1)
  feststeht.
- Markencheck (EUIPO/see.ip) zusammen mit dem Namen.
- Das Icon im gebauten Paket am Mac prüfen: Dock hell und dunkel, Finder, Installer.
- `../icon/logo-v4.vectorcraft` ist die Arbeitsdatei mit drei Artboards (Logo, Mobile Web,
  App-Icon). Darin ist der Schrägstrich noch eine Linie in Hintergrundfarbe, gültig sind nur
  die exportierten Dateien hier.
