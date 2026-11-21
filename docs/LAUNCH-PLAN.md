# Launch-Plan: vom Prototyp zum verkaufbaren Produkt

Stand: 18.11.2026, ergänzt 20.11.2026 um die Web-App (Phase 2W). Ausgangslage: Desktop-App
(Electron) und TUI (Go) funktionieren, der Kern (`ris_core`, Python) läuft als Kindprozess per
`uv`. Rechtliche Prüfung und Produktbewertung sind erledigt (Ergebnisse unten in „Hintergrund“).
Ziel: LexNav als Desktop-App (macOS, Windows) **und** als Web-App im Browser (Desktop und
Handy/Tablet), ein Abo für beides.

## So arbeitest du mit diesem Plan

- Die Schritte werden **der Reihe nach** abgearbeitet. Ein Schritt ist erst fertig, wenn alle
  Punkte unter **Fertig, wenn** erfüllt sind. Dann das Kästchen abhaken und committen.
- 🤖 = ein Agent kann den Schritt allein umsetzen. 👤 = nur du (Unterschrift, Konto,
  Geld, Entscheidung, Gespräche). 🤖👤 = Agent bereitet vor, du entscheidest oder gibst frei.
- Prompt für den Agenten, je Schritt:
  > Lies `docs/LAUNCH-PLAN.md`. Setze Schritt **X.Y** um, genau wie beschrieben. Halte dich an
  > `CLAUDE.md` (eigener Branch/Worktree via `vibe claude <task>`). Prüfe am Ende jeden Punkt
  > unter „Fertig, wenn“, hake den Schritt ab und trage Abweichungen unter „Notizen“ ein.
- Entscheidungen aus Phase 0 stehen in der Tabelle **Entscheidungen**. Agenten lesen sie dort
  und fragen nicht neu.
- Gates (🚦) sind Haltepunkte: Ist die Bedingung nicht erfüllt, nicht weitermachen, sondern
  zuerst die Ursache klären.
- Kosten sind Richtwerte zum Zeitpunkt der Planung, vor dem Kauf prüfen.

---

## Entscheidungen

Vor Phase 1 ausfüllen (Schritt 0.1–0.4). Danach gelten sie für alle Schritte.

| # | Frage | Entscheidung | Datum |
|---|---|---|---|
| E1 | Produktname (ohne „RIS“ am Anfang, kein Bundesadler, kein Rot-Weiß-Rot-Logo) | **LexNav** (vorbehaltlich Markencheck see.ip/TMview) | 20.11.2026 |
| E2 | Domain | lexnav.at (frei, noch kaufen); .com belegt seit 2013 (Dynadot, geparkt) → Ankauf anfragen, sonst lexnavapp.com | 20.11.2026 |
| E3 | Rechtsform (Einzelunternehmen / GmbH) | Einzelunternehmen (geplant; Haftung/Steuer mit Steuerberatung klären) | 20.11.2026 |
| E4 | Preismodell (Freemium-Abo / Einmalkauf / beides) und Preise | Freemium-Abo: Pro monatlich/jährlich + Kanzlei-weit nach Absprache; 14 Tage Test, 1× pro Organisation. Testpreise: Pro 12 €/Monat, 120 €/Jahr, Kanzlei ~100 €/Platz/Jahr (netto); endgültig in 6.4 | 20.11.2026 |
| E5 | Zahlungsanbieter (Merchant of Record: Lemon Squeezy oder Paddle) | Paddle | 18.11.2026 |
| E6 | Plattformen zum Start (Empfehlung: macOS + Windows; Linux später) | macOS + Windows; Linux später; dazu Web-App (E11) | 18.11.2026, ergänzt 20.11.2026 |
| E7 | TUI: mitverkaufen, gratis/Open Source, oder vorerst nicht anbieten | vorerst nicht anbieten | 18.11.2026 |
| E8 | KI-Suche (Jev): entfernen / selbst bezahlt im Abo / nur mit eigenem Key | im Pro-Abo, Kosten trage ich (Jev über eigenen Server/Proxy, Key nie in der App) | 18.11.2026 |
| E9 | shrinkwrap.legal: weglassen / Erlaubnis anfragen | weglassen | 18.11.2026 |
| E10 | Zielgruppe zuerst (Empfehlung: Steuerberatung + Konzipienten) | Steuerberatung, Konzipienten, Anwälte, Unternehmensjuristen | 18.11.2026 |
| E11 | Web-App | **Ja**: im Browser am Desktop und am Handy/Tablet, gleiche Oberfläche wie die Desktop-App (Phase 2W) | 20.11.2026 |
| E12 | Web-Architektur | Renderer der Desktop-App als Web-Seite; `ris_core` läuft auf eigenem Server in der EU (Empfehlung Hetzner) und spricht dasselbe JSON-RPC über WebSocket; ein gemeinsamer Cache der Rechtsdaten für alle Nutzer, Nutzerdaten je Konto getrennt (`docs/WEBAPP.md`) | 20.11.2026 |
| E13 | Konto und Daten im Web | Konto per Mail-Link (Magic Link), **keine Passwörter**; Passkey nicht zum Start. Markierungen, Projekte, Watchlist je Konto am Server. Pro = Konto mit Abo, gilt für Web **und** Desktop (ab Phase 3); Desktop bleibt ohne Konto nutzbar (Free bzw. Lizenzschlüssel), Sync Desktop↔Web optional später | 20.11.2026 |
| E14 | Mobil: PWA oder App-Store-App | PWA zuerst (zum Home-Bildschirm hinzufügen), keine Store-Apps zum Start. Native Hülle (z. B. Capacitor) erst bei Nachfrage (8.3) | 20.11.2026 |
| E15 | Free im Web | Quick Search und Lesen ohne Konto mit Tageslimit je IP; alles, was Daten speichert, mit Konto. Pro-Schnitt wie Desktop (`docs/PRICING.md`) erst ab Phase 3, bis dahin mit Konto alle Funktionen | 20.11.2026 |

---

## Phase 0 – Entscheiden und Rahmen klären (1 Woche)

### [ ] 0.1 Name und Domain festlegen 👤 ⏸ Domainkauf auf Hold (→ vor 7.1)
- 3–5 Namen sammeln. Kriterien: kein „RIS“ am Anfang, kein Eindruck eines offiziellen
  Angebots des Bundes (RIS-OGD-FAQ verlangt das), aussprechbar, .at und .com frei.
- Prüfen: Markenregister ([see.ip](https://see.ip.gv.at), EUIPO TMview), Firmenbuch, Google,
  App-Stores.
- Domain(s) kaufen.
- **Fertig, wenn:** E1 und E2 eingetragen, Domain gehört dir.

### [ ] 0.2 Rechtsform, Gewerbe, Steuer 👤 ⏸ auf Hold (spätestens vor 3.1)
- Gewerbe anmelden: freies Gewerbe „Dienstleistungen in der automatischen Datenverarbeitung
  und Informationstechnik“ (online über USP/GISA).
- Mit Steuerberatung klären: Kleinunternehmerregelung, SVS-Versicherung, Buchhaltung,
  ob Einzelunternehmen reicht (Haftung!).
- Betriebliches Bankkonto.
- **Fertig, wenn:** Gewerbeschein vorhanden, E3 eingetragen, Steuer-Setup geklärt.

### [x] 0.3 Preis- und Funktionsschnitt festlegen 👤🤖
- 🤖 Agent erstellt `docs/PRICING.md`: Tabelle aller Funktionen (aus README/Parity-Docs) mit
  Vorschlag „Free“ vs. „Pro“. Vorschlag: Free = Quick Search, Lesen, Strg+F, Inhaltsverzeichnis,
  im Browser öffnen. Pro = Fassungsvergleich, Stichtag, Watchlist, Projekte, Markierungen,
  Griffband, Split, Verweise/„geändert durch“, Findok-Richtlinien, EU-Recht.
- 👤 Du legst Preise fest (Richtwert zum Testen: 9–15 €/Monat bzw. 90–150 €/Jahr Pro,
  Kanzleilizenz pro Platz). Endgültig erst nach der Beta (Schritt 6.4).
- **Fertig, wenn:** `docs/PRICING.md` existiert, E4 eingetragen.

### [x] 0.4 Offene Produktfragen entscheiden 👤
- E5–E10 ausfüllen. Empfehlungen:
  - E5: Merchant of Record (Lemon Squeezy oder Paddle) – übernimmt EU-Umsatzsteuer,
    Rechnungen und Lizenzschlüssel.
  - E7: TUI vorerst gratis lassen bzw. nicht offiziell anbieten; Fokus Desktop.
  - E8: Jev zum Start abschalten (nur Volltext), später als Pro-Funktion mit eigenem Key auf
    deinem Server.
  - E9: weglassen, solange keine schriftliche Erlaubnis vorliegt.
- **Fertig, wenn:** Tabelle vollständig.

🚦 **Gate 0:** Alle Entscheidungen eingetragen. Sonst nicht mit Phase 1 anfangen.
*Stand 20.11.2026: E1–E10 eingetragen → Phase 1 freigegeben. Domainkauf (0.1) und Gewerbe/Steuer
(0.2) bewusst auf Hold, siehe Notizen. E11 (Web-App) beschlossen; E12–E15 am 20.11.2026 in Schritt W.1
entschieden (`docs/WEBAPP.md`).*

---

## Phase 1 – Rechtliche Pflichten im Produkt (1 Woche)

### [x] 1.1 shrinkwrap-Pause sichern 🤖
- Die Pause (Umgebungsvariable `RIS_NAVIGATOR_SHRINKWRAP`, Standard aus) ist im Arbeitsbaum,
  aber nicht committet. Committen.
- Bei E9 = weglassen: UI-Reste ausbauen – Taste `s` (TUI `help.go`, Desktop `keymap.ts`),
  Panel `renderSummary` (TUI `panels.go`), `RightPanel.tsx` Tab „Zusammenfassung“,
  README-Zeile „+ KI-Zusammenfassung von shrinkwrap.legal“. Gesetzesauflösung läuft nur
  noch über RIS; Tests anpassen.
- **Fertig, wenn:** keine Anfrage an `api.shrinkwrap.legal` ohne Variable (Test, der das
  prüft), alle Tests grün.

### [x] 1.2 Umbenennen 🤖
- Produktname aus E1 überall: `productName`, `appId` (`electron-builder.yml`),
  Fenstertitel, Menü, About-Dialog, README, Icon-Text falls vorhanden.
- Interne Paketnamen (`ris_core`, Datenpfad `~/.local/share/ris-navigator`) dürfen bleiben;
  wenn der Datenpfad geändert wird, alten Pfad beim Start migrieren.
- **Fertig, wenn:** im gebauten Paket taucht der alte Name nur noch in internen Pfaden auf.

### [x] 1.2a Neues App-Icon 🤖👤
- Anlass: Das jetzige Icon (`apps/desktop/build/icon.png`, rotes Squircle mit weißem §, aus
  `apps/desktop/scripts/make-icon.py`) wirkt beliebig und erinnert mit Rot-Weiß an
  Rot-Weiß-Rot, also an ein offizielles Angebot (siehe E1, RIS-OGD-FAQ).
- Anforderungen: passt zum Namen aus E1. Keine Staatssymbole, kein Bundesadler, kein
  Rot-Weiß-Rot, kein Paragraphzeichen als einziges Motiv (das nutzen viele Rechts-Apps).
  Bei 16 px (Windows-Taskleiste, Favicon) noch erkennbar, im hellen und dunklen Dock gut
  sichtbar. macOS-Raster einhalten (1024×1024, Motiv im Squircle laut Apple-Vorlage).
- 🤖 Agent entwirft 3–5 Konzepte als SVG in `docs/marketing/icon/` mit Vorschau-Blatt
  (Dock hell/dunkel, Taskleiste, 16/32/128/512 px nebeneinander).
- 👤 Du wählst ein Konzept, optional verfeinert es ein Designer (Richtwert 200–800 €).
- 🤖 Gewähltes SVG ist die Vorlage im Repo. Ein Skript (ersetzt `make-icon.py`) erzeugt
  daraus `icon.icns` (macOS), `icon.ico` (Windows, 16–256 px), `icon.png` sowie Favicon/Logo
  für Landingpage (5.2) und Paddle-Checkout (3.1). Altes Icon und alter Skriptweg entfallen.
- **Fertig, wenn:** neues Icon im gebauten Paket (Dock, Finder, Taskleiste, Installer, About),
  am mac im hellen und dunklen Modus geprüft, Dateien für Website und Paddle in
  `docs/marketing/assets/`.

### [x] 1.3 Quellenhinweise und Haftungsausschluss in der App 🤖
- About-Dialog („Über …“) und Einstellungen → „Datenquellen“:
  - RIS: „Datenquelle: RIS – Rechtsinformationssystem des Bundes, CC BY 4.0“ mit Link.
  - Parlament: „Datenquelle: Parlament Österreich, CC BY 4.0“.
  - EU: „© Europäische Union, https://eur-lex.europa.eu“ (+ Hinweis auf Änderungen:
    Darstellung umformatiert).
  - Findok: „Quelle: BMF Findok“.
- Fußzeile/Statusleiste dezent: „Quelle: RIS (CC BY 4.0)“ bzw. passende Quelle des offenen
  Dokuments.
- Hinweis sichtbar beim ersten Start und im About: „Inoffizielle App, kein Angebot des Bundes.
  Keine Rechtsberatung. Rechtsverbindlich sind nur die Kundmachungen im RIS / Amtsblatt.“
- **Fertig, wenn:** Hinweise in Desktop (und TUI, falls E7 ≠ nicht anbieten) sichtbar, Test für
  About-Inhalt.
- *Web (E11):* Die Texte liegen in `src/shared/legal.ts` und kommen mit dem gemeinsamen Renderer
  automatisch in die Web-App (W.2). Dort zusätzlich Fußzeile mit Impressum/Datenschutz/AGB-Links.

### [x] 1.4 Ehrlicher User-Agent 🤖
- Alle `Mozilla/5.0 (ris-navigator)` und `ris-navigator/0.1` in `ris_core` ersetzen durch
  `<Produktname>/<Version> (+https://<domain>/bot)` – eine Konstante in einem Modul.
- Seite `https://<domain>/bot` (in Phase 5 bauen) erklärt Zweck und Kontakt.
- **Fertig, wenn:** `grep -rn "Mozilla" packages/` leer, Tests grün, Netztests
  (`uv run pytest -m network`) grün. Wenn Findok/EUR-Lex den neuen UA blockt: notieren,
  nicht zurück auf Browser-UA, sondern Schritt 1.6 vorziehen.

### [x] 1.5 Drittlizenzen bündeln 🤖
- Skript `scripts/third-party-notices` erzeugt `THIRD_PARTY_NOTICES.txt` aus:
  npm (nur Produktionsabhängigkeiten, die im Bundle landen), Electron/Chromium
  (`LICENSES.chromium.html` liegt dem Electron-Build bei), Python-Pakete aus dem gebündelten
  Python (Schritt 2.1), Go-Module (falls TUI ausgeliefert wird).
- Datei wird ins Paket kopiert und ist im About-Dialog verlinkt.
- Build bricht ab, wenn eine Lizenz außerhalb einer Erlaubt-Liste auftaucht
  (MIT, BSD-*, Apache-2.0, ISC, 0BSD, BlueOak, MPL-2.0, PSF, Python-2.0, CC0, CC-BY-4.0, WTFPL).
- **Fertig, wenn:** Datei im gebauten Paket, Prüfung läuft im Build.
- *Web (E11):* Das Web-Bundle (JS/CSS, Schriften) wird an Nutzer ausgeliefert → dieselbe
  Prüfung im Web-Build, Datei unter `/drittlizenzen` erreichbar (W.2). Server-Pakete werden nicht
  verteilt, laufen aber auch durch die Erlaubt-Liste (AGPL wäre am Server ein Problem).

### [ ] 1.6 Datenquellen-Betreiber informieren 👤🤖 — 🤖 erledigt (`docs/legal/MAILS.md`), 👤 abschicken offen
- 🤖 Agent entwirft drei kurze Mails (Zweck, erwartete Last, Caching, Kontakt):
  - BKA, ris.it@bka.gv.at (OGD-FAQ bittet bei größerer Nutzung um Info).
  - BMF Findok: Nutzung der Findok-Schnittstelle, Frage nach offizieller Schnittstelle /
    Erlaubnis.
  - Optional shrinkwrap.legal (nur wenn E9 = anfragen).
- 👤 Du schickst sie ab und legst Antworten in `docs/legal/` ab.
- **Fertig, wenn:** Mails verschickt; bei Findok-Absage: Findok-Funktion abschalten oder
  auf Links ins Web reduzieren (eigener Schritt).
- *Web (E11):* **Vor dem Versand** die Entwürfe ergänzen: Mit der Web-App kommen die Abrufe auch
  von einem Server (feste IP, gemeinsamer Cache für alle Nutzer, Lastgrenze je Host für den ganzen
  Server). Bei Findok ausdrücklich fragen, ob ein Abruf über einen Server erlaubt ist. Ohne
  Zustimmung: Findok in der Web-App nur als Link ins Findok-Web, in der Desktop-App wie bisher.

### [ ] 1.7 Eigene Rechtstexte 👤🤖 — 🤖 erledigt (Entwürfe, EULA beim Start), 👤 Prüfung offen
- 🤖 Agent erstellt Entwürfe in `docs/legal/`: EULA (Nutzungslizenz, keine Gewähr für
  Richtigkeit/Aktualität der Rechtsdaten, Haftungsbeschränkung, Abo/Kündigung verweist auf
  Zahlungsanbieter), Datenschutzerklärung (welche Daten lokal, welche Anfragen an welche
  Server, Zahlungsanbieter, ggf. Fehlerberichte), Impressum (§ 5 ECG, § 25 MedienG).
- 👤 Von Anwalt/Rechtsberatung prüfen lassen (Richtwert: einmalig einige hundert Euro).
  Alternativ Generator der WKO für Impressum/Datenschutz.
- `LICENSE` im Repo: proprietär („All rights reserved“), `package.json` `license` anpassen.
- *Web (E11):* zusätzlich nötig bzw. zu ergänzen:
  - AGB für den Online-Dienst (Konto, Verfügbarkeit, Sperre bei Missbrauch, Kündigung; Verkauf
    läuft über Paddle als Händler, E5).
  - Datenschutz: Hoster und Standort (EU), Konto-Daten, gespeicherte Markierungen/Projekte am
    Server, Server-Logs (Speicherdauer), nur technisch nötige Cookies (Sitzung) → kein
    Cookie-Banner, Rechte auf Auskunft/Löschung/Export, Auftragsverarbeitungsvertrag mit dem Hoster.
  - Impressum auch in der Web-App verlinkt.
- **Fertig, wenn:** geprüfte Texte liegen vor, EULA wird beim ersten Start angezeigt
  (Zustimmung gespeichert); für das Web zusätzlich AGB/Datenschutz bei der Kontoanlage bestätigt.

🚦 **Gate 1:** Nichts in der App widerspricht den Bedingungen einer Datenquelle. Antworten aus 1.6
abgelegt oder 14 Tage ohne Antwort verstrichen (dann mit vorsichtiger Last weiter). Für die
Web-App gilt das Gate erst, wenn die Mails den Server-Zugriff erwähnt haben (siehe 1.6).

---

## Phase 2 – Installierbar wie eine normale App (2–3 Wochen)

### [ ] 2.1 Python-Kern ins Paket bündeln 🤖
- Ziel: Doppelklick genügt, kein `uv`, kein Python, kein Repo beim Kunden.
- Weg (bevorzugt): Kern mit PyInstaller (`--onedir`) zu einer Binary `ris-bridge` bauen, je
  Plattform; liegt in `resources/bridge/` der App (`extraResources` in `electron-builder.yml`).
  Alternative: `python-build-standalone` + vorinstallierte `site-packages`.
- `apps/desktop/src/main/repo.ts`/`bridge.ts`: Reihenfolge `--bridge` > `RIS_BRIDGE` >
  gebündelte Binary > bisherige `uv`-Variante (nur Entwicklung). Repo-Dialog in den
  Einstellungen nur noch im Entwicklermodus.
- Skript `scripts/build-bridge.sh` (macOS arm64/x64, Windows x64 per CI).
- **Fertig, wenn:** gepackte App startet auf einem Rechner ohne uv/Python/Repo (frisches macOS-
  Benutzerkonto bzw. Windows-VM), Smoke-Test `test/smoke-electron.sh` gegen das Paket grün.
  Nur auf `mac` (`vibe where`) als bestanden markieren.

### [ ] 2.2 Datenablage und erster Start 🤖
- Datenbank in den Plattform-Standardordner (`app.getPath('userData')`), Migration vom alten
  Pfad, `RIS_NAVIGATOR_DB` bleibt für Entwicklung.
- Erster Start: Willkommensbildschirm mit 5 Beispiel-Eingaben (`533 abgb`, `art 6 dsgvo`,
  `estr rz 102`, `4 Ob 8/25t`, `jud zu 879 abgb`), EULA-Zustimmung, Hinweis „inoffiziell“.
- Sauberes Verhalten ohne Netz: klare Meldung, Cache weiter lesbar.
- **Fertig, wenn:** neues Benutzerkonto → App öffnen → erste Suche ohne Anleitung möglich.

### [ ] 2.3 macOS: signieren und notarisieren 👤🤖
- 👤 Apple Developer Program (ca. 99 USD/Jahr), „Developer ID Application“-Zertifikat,
  App-spezifisches Passwort bzw. API-Key für Notarisierung.
- 🤖 `electron-builder.yml`: `identity` setzen, `hardenedRuntime`, Entitlements,
  `notarize`. Zugangsdaten nur als Umgebungsvariablen/CI-Secrets, nie im Repo.
- Die gebündelte Bridge-Binary mitsignieren.
- **Fertig, wenn:** DMG auf fremdem Mac öffnet ohne Gatekeeper-Warnung
  (`spctl -a -vv` meldet „Notarized Developer ID“).

### [ ] 2.4 Windows: bauen, testen, signieren 👤🤖
- 🤖 Windows-Build in CI (GitHub Actions `windows-latest`): Bridge-Binary + NSIS-Installer.
  Pfade, Tastenkürzel (Strg statt ⌘), Menü, Schriften prüfen; Fehler beheben.
- 👤 Code-Signing: Azure Trusted Signing (günstig, Abo) oder OV/EV-Zertifikat.
- **Fertig, wenn:** Installer auf Windows 11 installiert ohne SmartScreen-Blockade
  (Warnung kann anfangs noch erscheinen, bis Reputation da ist), alle Smoke-Abläufe gehen.

### [ ] 2.5 Automatische Updates 🤖
- `electron-updater` mit GitHub Releases (privates Repo braucht Token → besser eigener
  Update-Server/S3/R2 mit `generic`-Provider).
- Update-Prüfung beim Start und alle 6 h, Hinweis „Neu starten zum Aktualisieren“.
- Release-Kanäle: `beta` und `stable`.
- **Fertig, wenn:** Version 0.9.0 installiert → 0.9.1 veröffentlicht → App aktualisiert sich
  selbst (macOS und Windows).

### [ ] 2.6 CI/CD 🤖
- GitHub Actions: bei jedem Push Tests (pytest, go test, pnpm typecheck/lint/test).
  Bei Tag `v*`: Bridge bauen, App bauen, signieren, notarisieren, Release hochladen,
  `THIRD_PARTY_NOTICES` erzeugen.
- Versionsnummer an einer Stelle (z. B. `package.json`), Kern liest sie mit.
- *Web (E11):* bei Push auf `main` Web-Build + Server-Image bauen und auf die Vorschau-Umgebung
  ausrollen; bei Tag `v*` in die Produktion (W.7).
- `CHANGELOG.md` pflegen (Keep a Changelog).
- **Fertig, wenn:** `git tag v0.9.0 && git push --tags` erzeugt ohne Handarbeit signierte
  Installer für macOS und Windows.

🚦 **Gate 2:** Eine Person ohne Entwicklerkenntnisse installiert die App auf Mac und Windows allein
und findet in unter 2 Minuten einen Paragraphen.

---

## Phase 2W – Web-App für Browser am Desktop und am Handy (3–5 Wochen)

Kann nach 2.1 parallel zu 2.3–2.5 laufen (Signieren braucht 0.2, das Web nicht). Muss vor
Phase 3 fertig sein, weil Lizenz und Kauf im Web am Konto hängen (W.4).

Ausgangslage im Code: Der Renderer spricht nur über das Interface `Transport`
(`apps/desktop/src/renderer/src/lib/rpc.ts`) mit dem Kern, dazu ein paar Electron-Aufrufe über
`window.ris` (`copy`, `openExternal`, `openNotices`, `chooseRepo`, `quit`, `restart`, `info`,
`status`, `setTheme`, `setContext`, `onCommand`, `onBridgeDown`). Der Kern hat `serve()` in
`ris_core/bridge.py` (JSON-RPC über stdin/stdout) und eine SQLite-`Store` je Installation.

### [x] W.1 Architektur entscheiden 🤖👤
- 🤖 `docs/WEBAPP.md`: Varianten mit Kosten, Aufwand, Datenschutz und Last am RIS vergleichen:
  (a) Kern am Server, Renderer im Browser (Vorschlag E12),
  (b) Kern im Browser (Pyodide/WebAssembly, alles lokal; Problem: CORS der Quellen, Größe),
  (c) eigener schlanker Web-Client gegen eine REST-API.
  Dazu: Hoster in der EU (z. B. Hetzner, Fly.io Frankfurt, Scaleway), Datenbank (SQLite je Konto
  oder Postgres), Anmeldung (Mail-Link/Passkey, z. B. eigene Umsetzung oder Anbieter mit
  EU-Region), geschätzte Kosten bei 100/1 000 aktiven Nutzern.
- 👤 Du entscheidest E12–E15.
- **Fertig, wenn:** E12–E15 eingetragen, `docs/WEBAPP.md` beschreibt das Zielbild in einer
  Skizze (Browser ↔ Server ↔ RIS/Findok/EUR-Lex/Parlament).

### [x] W.2 Renderer plattformneutral 🤖
- Alle `window.ris`-Aufrufe hinter ein Interface `Host` (`src/renderer/src/lib/host.ts`) mit zwei
  Umsetzungen: Electron (wie heute) und Web (Zwischenablage über `navigator.clipboard`, Links per
  `window.open`, Drittlizenzen als Seite, kein `quit`/`restart`/`chooseRepo`, Menü-Befehle nur
  über Tastenkürzel und Befehlspalette, Theme über `prefers-color-scheme`).
- `Transport` für das Web: WebSocket zum Server, gleiche Nachrichten wie heute (Anfrage-ID,
  Ereignisse, Abbruch), automatische Neuverbindung, klare Meldung bei Verbindungsverlust.
- Eigener Build: `apps/web` (Vite, nutzt den Renderer-Code aus `apps/desktop/src/renderer` und
  `src/shared` mit) oder zweiter Einstieg in `apps/desktop` – das entscheidet der Agent nach
  Aufwand, Begründung in `docs/WEBAPP.md`.
- Electron-only Bereiche (Repo-Dialog, Fenster-Titelleiste, native Menüs) im Web ausblenden.
- **Fertig, wenn:** `pnpm dev:web` startet die App im Browser gegen einen lokalen Server, alle
  bisherigen Renderer-Tests laufen mit beiden Hosts, Desktop-Smoke (`test/smoke-electron.sh`)
  weiter grün.

### [x] W.3 Kern als Web-Server 🤖
- `ris_core.web` (z. B. Starlette + uvicorn): WebSocket `/rpc` mit demselben Protokoll wie
  `serve()`, `GET /health`, statische Auslieferung des Web-Builds.
- Nur erlaubte Ops (Allow-Liste); alles mit Dateisystem, Repo-Pfad oder Einstellungen des
  Servers ist gesperrt.
- Getrennt: **gemeinsamer Cache** der Rechtsdaten (alle Nutzer, spart Last am RIS) und
  **Nutzerdaten** je Konto (Markierungen, Projekte, Watchlist, Verlauf, Einstellungen) – kein
  Konto sieht Daten eines anderen (Test).
- Lastgrenze je Quelle für den ganzen Server (nicht je Nutzer), Backoff bei 429/503 (mit 4.3
  zusammen umsetzen), Rate-Limit je Konto und je IP (für Free ohne Konto, E15).
- Docker-Image, Konfiguration nur über Umgebungsvariablen.
- **Fertig, wenn:** zwei Konten parallel arbeiten ohne Datenmischung (Test), Last-Test mit
  50 simulierten Nutzern bleibt unter der Lastgrenze je Quelle (Log), alle Kern-Tests grün.

### [ ] W.4 Konten und Anmeldung 🤖👤
- Anmeldung per Mail-Link (E13, Ablauf in `docs/WEBAPP.md`), Sitzung als `HttpOnly`/`Secure`/`SameSite`-Cookie.
  Keine Passwörter speichern.
- Kontoanlage: Zustimmung zu AGB/Datenschutz (1.7) mit Version speichern (wie `eula_accepted`).
- Konto löschen (alle Daten weg) und Export als JSON (DSGVO Art. 17/20; Format wie 4.5, damit
  Import in die Desktop-App geht).
- 👤 Mail-Versand (z. B. Postmark/Brevo, EU) einrichten, Absender `noreply@<domain>` (nach 7.0;
  bis dahin Vorschau-Adresse).
- **Fertig, wenn:** Anmelden, Abmelden, Löschen, Export funktionieren (Tests), Sitzung läuft nach
  30 Tagen ohne Nutzung ab.

### [ ] W.5 Mobile Oberfläche 🤖
- Gleiche App, angepasst unter 768 px Breite:
  - Start = Quick Search (großes Eingabefeld oben), keine geteilten Ansichten.
  - Untere Leiste: Suche, Verlauf/Watchlist, Projekte, Mehr.
  - Inhaltsverzeichnis, Verweise, Fassungen als Bottom-Sheets; Fassungsvergleich untereinander
    statt nebeneinander.
  - Tippflächen ≥ 44 px, nichts nur per Hover, Markieren per langem Drücken, Safe-Area (Notch).
  - Tastenkürzel und Befehlspalette nur, wenn eine Tastatur da ist (Tablet).
- Tablet (768–1 024 px): Desktop-Layout mit einklappbaren Leisten.
- Tests: Playwright mit Viewports iPhone/Android/iPad, Screenshots hell/dunkel.
- **Fertig, wenn:** die fünf Beispiel-Eingaben aus 2.2 gehen am Handy ohne Zoomen und ohne
  Tastatur-Tricks; am mac im iOS-Simulator (Safari) und in Chrome-Mobil-Emulation geprüft,
  👤 einmal auf einem echten Android- und iPhone-Gerät.

### [ ] W.6 PWA 🤖
- Web-Manifest (`docs/marketing/assets/web/site.webmanifest` als Vorlage), Icons aus 1.2a,
  Service Worker: App-Hülle offline, zuletzt gelesene Dokumente lesbar ohne Netz, klare
  Offline-Meldung bei neuer Suche.
- Update-Hinweis „Neue Version – neu laden“ (Gegenstück zu 2.5).
- **Fertig, wenn:** Lighthouse-PWA-Prüfung bestanden, App lässt sich auf iOS und Android zum
  Home-Bildschirm hinzufügen und startet ohne Browserleiste.

### [ ] W.7 Hosting und Betrieb 🤖👤
- 👤 Konto beim Hoster (E12), Auftragsverarbeitungsvertrag abschließen, Kostenlimit/Alarm.
- 🤖 Zwei Umgebungen: `staging` (Vorschau-Adresse, Beta) und `production`
  (`app.<domain>` nach 7.0). TLS, tägliche Sicherung der Nutzerdaten mit Wiederherstellungs-Test,
  Überwachung (Uptime, Fehler, Last je Quelle), Logs ohne Suchbegriffe/Inhalte, Speicherdauer
  laut Datenschutzerklärung.
- Ausrollen per CI (2.6), Rücksprung auf die vorige Version mit einem Befehl.
- **Fertig, wenn:** `staging` läuft, Sicherung zurückgespielt und geprüft, Ausfall des Servers
  löst eine Benachrichtigung aus.

### [ ] W.8 Sicherheit 🤖
- Prüfliste nach OWASP ASVS Stufe 1 in `docs/WEBAPP.md` abarbeiten: Anmeldung, Sitzungen,
  Zugriff nur auf eigene Daten, Eingaben, Content-Security-Policy, Abhängigkeiten
  (Dependabot/`pip-audit`/`pnpm audit` in CI), Geheimnisse nur als Secrets.
- Kein Weg, über den Server beliebige URLs abzurufen (SSRF): der Kern ruft nur die bekannten
  Quellen.
- **Fertig, wenn:** Prüfliste abgehakt, automatisierte Tests für Datentrennung und Rate-Limit,
  kein offener kritischer Fund aus den Audits.

🚦 **Gate 2W:** Eine Person ohne Anleitung findet am Handy (iPhone/Safari und Android/Chrome)
und im Desktop-Browser in unter 2 Minuten einen Paragraphen; eine Markierung am Handy ist am
Desktop-Browser sichtbar; der Server bleibt im Last-Test unter der Lastgrenze je Quelle.

---

## Phase 3 – Lizenzierung und Bezahlung (1–2 Wochen)

### [ ] 3.1 Konto beim Zahlungsanbieter 👤
- Lemon Squeezy oder Paddle (E5) anlegen, Firma/Gewerbe, Bankkonto, Steuerdaten hinterlegen.
- Produkte anlegen: Pro monatlich, Pro jährlich, ggf. Kanzlei (Menge = Plätze), Testphase
  14 Tage. Lizenzschlüssel aktivieren (Aktivierungslimit z. B. 3 Geräte).
- **Fertig, wenn:** Testkauf im Testmodus liefert Mail mit Lizenzschlüssel.

### [ ] 3.2 Lizenzprüfung in der App 🤖
- Modul `apps/desktop/src/main/license.ts`: Schlüssel eingeben (Einstellungen → Lizenz),
  Aktivierung über die License-API des Anbieters, Ergebnis signiert/zeitgestempelt lokal
  speichern, Online-Prüfung höchstens 1×/Tag, **14 Tage offline** gültig.
- Free/Pro-Schnitt aus `docs/PRICING.md` in einer Stelle (`features.ts`): Pro-Funktionen
  zeigen im Free-Modus einen freundlichen Hinweis mit „Pro testen“, kein Absturz, keine
  Datenverluste (Markierungen bleiben lesbar).
- Prüfung im Main-Prozess, nicht im Renderer. Kein Kopierschutz-Wettrüsten – Ziel ist,
  ehrlichen Kunden das Bezahlen leicht zu machen.
- *Web (E13):* Pro hängt am Konto. Paddle-Webhooks (Kauf, Verlängerung, Kündigung) setzen den
  Status am Server; die Prüfung passiert am Server, nicht im Browser. Desktop: Lizenzschlüssel
  **oder** Anmeldung mit dem Konto – ein Abo gilt für beide. `features.ts` gilt für Desktop und
  Web gleich.
- Tests mit Fake-Lizenzserver.
- **Fertig, wenn:** Testkauf → Schlüssel → Pro freigeschaltet; Abo gekündigt → nach Ablauf +
  Kulanz zurück auf Free; Offline-Fall getestet. Web: Testkauf im Browser → Konto sofort Pro;
  dasselbe Konto schaltet die Desktop-App frei.

### [ ] 3.3 Kauf-Ablauf 🤖
- „Pro kaufen“ öffnet den Checkout des Anbieters im Browser; nach Kauf Schlüssel per Mail,
  optional Deep-Link `<produkt>://activate?key=…` zur Ein-Klick-Aktivierung.
- „Abo verwalten“ führt zum Kundenportal des Anbieters.
- *Web:* Checkout als Paddle-Overlay direkt in der Web-App, auch am Handy.
- **Fertig, wenn:** gesamter Ablauf im Testmodus von Klick bis Pro ohne Handarbeit (Desktop und
  Web, Web auch am Handy).

### [ ] 3.2a KI-Suche (Jev) über eigenen Proxy 🤖👤
- Anlass: E8 („im Pro-Abo, Kosten trage ich“). Der Key darf nie in der App liegen.
- 🤖 Kleiner Server (z. B. Cloudflare Worker/Vercel Function, oder als Teil des Web-Servers aus
  W.3, dann prüft er das Konto statt des Schlüssels): nimmt Suchtext + Lizenzschlüssel,
  prüft die Lizenz (3.2), Rate-Limit pro Lizenz (z. B. 200 Anfragen/Tag), ruft Jev mit dem
  serverseitigen Key, gibt die Deutung zurück. Speichert keinen Suchtext (Datenschutz 1.7).
- `ris_core.jev`: statt `TYPESAFE_API_KEY` den Proxy ansprechen (Lizenz im Header); ohne Pro
  bzw. offline: nur Regeln + Volltext wie heute.
- 👤 Konto beim KI-Anbieter, Kostenlimit setzen, Anbieter in der Datenschutzerklärung eintragen.
- Bis dahin in der Beta: Jev aus oder Beta-Proxy mit festem Kontingent.
- **Fertig, wenn:** Pro-Lizenz → freie Eingabe wird gedeutet; Free/ungültige Lizenz → sauberer
  Rückfall ohne Fehler; Rate-Limit greift (Test); kein Key im gebauten Paket (`grep`).

🚦 **Gate 3:** Echter Kauf mit eigener Karte (danach erstatten) funktioniert, Rechnung korrekt
mit Umsatzsteuer – einmal aus der Desktop-App, einmal aus der Web-App am Handy.

---

## Phase 4 – Qualität und Betrieb (laufend, vor Beta abschließen)

### [ ] 4.1 Schnittstellen-Wächter 🤖
- Täglicher CI-Job (`schedule`): `uv run pytest -m network` gegen RIS, Findok, Parlament,
  Cellar/EUR-Lex. Bei Fehler: Issue/Mail an dich.
- In der App: wenn eine Quelle ausfällt, gezielte Meldung („Findok derzeit nicht erreichbar“)
  statt allgemeinem Fehler.
- Web: gleiche Meldungen im Browser; Server-Ausfall zeigt „LexNav-Server nicht erreichbar“.
- **Fertig, wenn:** absichtlich kaputte URL löst Benachrichtigung aus.
- *Stand:* App-Meldungen je Quelle (Statusleiste) + Workflow `interface-watch.yml` fertig; offen: einmal per „Run workflow“ mit kaputter canary_url auslösen (nur auf GitHub möglich), Web-Teil.

### [ ] 4.2 Fehlerberichte (opt-in) 🤖
- Absturz-/Fehlerberichte nur mit Zustimmung (Einstellung, beim ersten Start gefragt),
  z. B. Sentry (EU-Region) oder eigener Endpoint. Keine Suchbegriffe/Dokumentinhalte senden.
- In Datenschutzerklärung (1.7) aufnehmen.
- Web: Fehler aus dem Browser und vom Server, ebenfalls ohne Inhalte; Zustimmung je Konto.
- **Fertig, wenn:** absichtlicher Fehler erscheint im Dashboard, ohne Inhalte.

### [x] 4.3 Last und Caching (App/Core) 🤖
- Prefetch und parallele Anfragen begrenzen (z. B. max. 4 gleichzeitig je Host, Backoff bei
  429/503). Cache-Laufzeiten dokumentieren.
- Für die Web-App entscheidend: Grenzen gelten für den **ganzen Server**, nicht je Nutzer;
  gemeinsamer Cache (W.3) mit Laufzeiten je Dokumentart (Gesetzestext kürzer, Entscheidungen
  länger).
- **Fertig, wenn:** Öffnen des ABGB erzeugt nachvollziehbar begrenzte Last (Log), Tests grün;
  Web: Cache-Trefferquote im Log sichtbar.
- *Stand:* `ris_core/net.py`: max. 4 gleichzeitig je Host (prozessweit, gilt auch für den Web-Server), Backoff bei 429/503 mit Retry-After, Log; `tests/test_net.py`. Web-Cache-Quote offen (W.3).

### [ ] 4.4 Support-Kanal 👤🤖
- Support-Mail `support@<domain>`, im Menü „Hilfe → Problem melden“ (öffnet Mail mit Version,
  OS, letzte Fehlermeldung – ohne Inhalte).
- 🤖 Kurze Hilfe-Seiten (FAQ, Tastenkürzel, Eingabe-Beispiele) aus README erzeugen.
- **Fertig, wenn:** Menüpunkt funktioniert, FAQ online (Phase 5).

### [x] 4.5 Datensicherung und Geräte (Desktop) 🤖
- Export/Import von Markierungen, Projekten, Watchlist (JSON), damit Kunden Geräte wechseln
  können. Dasselbe Format wie der Konto-Export im Web (W.4): Desktop → Web und zurück geht per
  Datei. (Automatischer Sync Desktop↔Web: erst nach dem Launch, wenn Nachfrage besteht; im Web
  ist er zwischen Geräten durch das Konto schon da.)
- **Fertig, wenn:** Export auf Gerät A → Import auf Gerät B ergibt denselben Stand.
- *Stand:* `ris_core/userdata.py` (JSON, Import führt zusammen, ungültige Datei ändert nichts), Menü/Befehle in der App; `tests/test_userdata.py`. Web-Konto-Export (W.4) nutzt dasselbe Format.

---

## Phase 5 – Website und Marketing-Material (1–2 Wochen, parallel zu Phase 3/4 möglich)

### [ ] 5.1 Positionierung festschreiben 👤🤖
- 🤖 Agent erstellt `docs/marketing/POSITIONING.md`: ein Satz Nutzenversprechen
  (Vorschlag: „Jede Norm, jede Entscheidung, jede Randzahl – in einer Sekunde.“), Zielgruppen
  mit je 3 Kernnutzen, Abgrenzung (ersetzt keine Kommentar-Datenbank, ergänzt sie;
  schneller als das RIS), Einwände + Antworten („RIS ist gratis“, „wir haben RDB“).
- 👤 Du schärfst nach Gesprächen mit 3–5 Leuten aus der Zielgruppe.
- **Fertig, wenn:** Datei abgestimmt, Agenten nutzen sie für alle Texte.

### [ ] 5.2 Landingpage 🤖
- Statische Seite (z. B. Astro/Next auf Vercel oder Cloudflare Pages) auf der Domain:
  Hero mit Nutzenversprechen + kurzes Video/GIF (Quick Search), 3 Kernfunktionen
  (Quick Search, Fassungsvergleich/Watchlist, RIS+Findok+EU an einem Ort), Preise,
  FAQ, Download **und „Im Browser öffnen“** (Web-App, auch am Handy), Warteliste/Beta-Anmeldung
  (Mail), Impressum, Datenschutz, EULA, AGB (Web),
  Seite `/bot` (für User-Agent), Quellenhinweise. Logo/Favicon aus Schritt 1.2a.
- Datenschutzfreundliche Statistik ohne Cookie-Banner (z. B. Plausible/Vercel Analytics).
- SEO: Titel/Meta für „RIS schneller durchsuchen“, „Fassungsvergleich Gesetz“,
  „EStR Randzahl finden“, „Findok Suche“ usw.
- **Fertig, wenn:** Seite live, Lighthouse ≥ 90, Anmeldung zur Warteliste landet in einer Liste.

### [ ] 5.3 Demo-Material 🤖👤
- 🤖 Screenshots (hell/dunkel) per `test/smoke-electron.sh` bzw. Skript, je Kernfunktion;
  zusätzlich Handy-Screenshots aus der Web-App (W.5, Playwright).
- 👤 60-Sekunden-Video (Bildschirmaufnahme): `533 abgb` → `f` Fassungen → `c` Vergleich →
  `jud zu 879 abgb` → `estr rz 102`.
- **Fertig, wenn:** Material auf Landingpage und in `docs/marketing/assets/`.

### [ ] 5.4 Inhalte für Suche und Vertrauen 🤖👤
- 🤖 5 Artikel/Hilfeseiten, die Suchanfragen abholen: „Fassungen eines Paragraphen im RIS
  vergleichen“, „Randzahl in den EStR finden“, „Judikatur zu einer Norm finden“,
  „Was hat sich im Gesetz geändert? (BGBl → Regierungsvorlage)“, „DSGVO-Artikel samt
  EuGH-Rechtsprechung“. Jeweils mit kurzer App-Demo.
- 👤 Fachlich gegenlesen.
- **Fertig, wenn:** Artikel online und intern verlinkt.

---

## Phase 6 – Beta mit echten Nutzern (4–6 Wochen)

### [ ] 6.1 Beta-Nutzer gewinnen 👤
- Ziel: 20–30 Tester, davon mind. 10 aktiv. Wege:
  - persönliches Netzwerk (Studienkollegen, Konzipienten, Steuerberatungskanzleien),
  - LinkedIn-Beitrag mit Video,
  - Juristen-/Steuer-Communities (z. B. Fachgruppen, Uni-Alumni, Jungjuristen-Verbände,
    Konzipientenvertretungen der Kammern),
  - Warteliste der Landingpage.
- Beta kostenlos mit Pro freigeschaltet (Beta-Schlüssel bzw. Beta-Konto im Web),
  Gegenleistung: 2 kurze Gespräche.
- Die Web-App senkt die Hürde (kein Installieren, auch am Handy) → Einladung per Link auf
  `staging`, Desktop-App für alle, die sie wollen.
- **Fertig, wenn:** ≥ 20 Installationen.

### [ ] 6.2 Feedback einsammeln 👤🤖
- 🤖 Fragebogen (5 Fragen) + Gesprächsleitfaden in `docs/marketing/BETA.md`:
  Wofür nutzt du es? Was hat gefehlt? Was würdest du zahlen? Würdest du es weiterempfehlen
  (0–10)? Was nutzt du sonst (RIS, RDB, Lexis, Linde, flexlex)? Desktop, Browser oder Handy –
  wofür jeweils?
- 👤 Gespräche führen, Notizen in `docs/marketing/feedback/`.
- **Fertig, wenn:** ≥ 10 Gespräche dokumentiert.

### [ ] 6.3 Beta-Rückmeldungen umsetzen 🤖
- 🤖 Agent fasst Feedback zu einer priorisierten Liste zusammen (Häufigkeit × Schwere) und
  setzt die Top 5 Fehler/Lücken um, je eigener Branch.
- **Fertig, wenn:** Top 5 erledigt, Beta-Update ausgeliefert.

### [ ] 6.4 Preise endgültig festlegen 👤
- Anhand der Zahlungsbereitschaft aus 6.2 Preise und Free/Pro-Schnitt anpassen
  (`docs/PRICING.md`, Zahlungsanbieter, Landingpage). Server-Kosten je aktivem Web-Nutzer aus
  W.7 einrechnen; Free im Web (E15) bestätigen oder einschränken.

🚦 **Gate 4 (Go/No-Go):** Mindestens 5 Beta-Nutzer nutzen die App wöchentlich und mindestens 5
sagen, sie würden zum festgelegten Preis zahlen. Sonst: Positionierung/Zielgruppe ändern und
Phase 6 wiederholen, statt zu launchen.

---

## Phase 7 – Launch (1–2 Wochen)

### [ ] 7.0 Domain und Adressen 👤🤖 (aus 0.1, auf Hold bis hierher)
- 👤 Markencheck „LexNav“ (see.ip, TMview, Klassen 9/42), dann `lexnav.at` kaufen (ggf.
  lexnav.com bei Dynadot anfragen). Bis dahin läuft die Landingpage (5.2) auf einer
  Vorschau-Adresse des Hosters.
- 🤖 DNS auf die Landingpage, `app.<domain>` auf die Web-App (W.7), `/bot`-Seite erreichbar
  (User-Agent 1.4), Mail `support@` (4.4) und `noreply@` (W.4), Update-Server-Adresse (2.5)
  prüfen.
- Wird ein anderer Name/Domain nötig: `apps/desktop/src/shared/brand.ts`,
  `ris_core/useragent.py`, Rechtstexte, Landingpage anpassen.
- **Fertig, wenn:** `https://lexnav.at/bot` liefert die Seite, Mail an `support@` kommt an.

### [ ] 7.1 Release 1.0 🤖
- Letzter Durchlauf aller Tests (inkl. Netz und Smoke auf mac), `CHANGELOG`, Tag `v1.0.0`,
  Kanal `stable`. Beta-Schlüssel laufen nach 30 Tagen aus, Beta-Nutzer bekommen
  Rabattcode (z. B. 50 % im ersten Jahr).
- Web: `production` ausrollen, Beta-Konten bleiben erhalten (Daten werden übernommen).
- **Fertig, wenn:** Installer auf der Landingpage, Update von Beta auf 1.0 funktioniert,
  `https://app.<domain>` läuft am Desktop-Browser und am Handy.

### [ ] 7.2 Ankündigung 👤🤖
- 🤖 Texte entwerfen: LinkedIn-Post, Mail an Warteliste, Mail an Beta-Nutzer (mit Bitte um
  Empfehlung/Bewertung), kurze Pressemitteilung.
- 👤 Veröffentlichen/versenden. Kanäle:
  - LinkedIn (eigenes Profil + Gruppen),
  - Fachmedien anschreiben (Rechts- und Steuer-Newsletter, Kammer-Mitteilungen,
    Uni-/Fakultätsnewsletter),
  - Kanzleien und Steuerberatungen der Zielgruppe direkt (10 persönliche Mails pro Woche),
  - data.gv.at: App beim OGD-Portal eintragen (RIS-OGD-FAQ lädt dazu ein).
- **Fertig, wenn:** alle Kanäle bespielt, Termine für Folge-Posts im Kalender.

### [ ] 7.3 Kanzlei-Angebot 👤🤖
- 🤖 Einseiter (PDF) für Kanzleien: Nutzen, Preis pro Platz, Datenschutz (Desktop: alles lokal;
  Web: Server in der EU, AV-Vertrag auf Anfrage), Installation bzw. Browser, Kontakt.
- 👤 5 Kanzleien/Steuerberatungen für eine Demo (15 min) anfragen.
- **Fertig, wenn:** Einseiter fertig, ≥ 5 Demos vereinbart.

---

## Phase 8 – Nach dem Launch (laufend)

### [ ] 8.1 Kennzahlen wöchentlich 👤🤖
- Downloads, aktive Installationen (über Update-Prüfung, anonym), Testphasen gestartet,
  Umwandlung Test → zahlend, Kündigungen, Support-Anfragen, Ausfälle der Schnittstellen.
- 🤖 Agent erstellt monatlich `docs/marketing/reports/YYYY-MM.md` aus Anbieter- und
  Statistik-Daten.

### [ ] 8.2 Wartungsrhythmus 🤖
- Monatlich: Abhängigkeiten aktualisieren (Electron-Sicherheitsupdates zeitnah),
  Release. Schnittstellen-Wächter (4.1) beobachten, Brüche innerhalb von 48 h beheben.

### [ ] 8.3 Ausbau nach Nachfrage 👤
- Kandidaten (nur wenn Kunden danach fragen): Sync Desktop↔Web über das Konto (Web-Geräte
  untereinander sind schon synchron), Store-Apps für iOS/Android (E14), Landesrecht-Ausbau, Linux
  (die Web-App deckt es vorerst ab), KI-Suche als Pro-Funktion über eigenen Server,
  Team-Projekte, Kooperation/Lizenz mit shrinkwrap.legal, TUI als Pro-Beigabe.

---

## Hintergrund (Ergebnisse der Prüfung vom 18.11.2026)

- **Inhalte:** Gesetze, Verordnungen, Entscheidungen, Erlässe sind nach § 7 UrhG frei.
  RIS- und Parlamentsdaten: CC BY 4.0 (Namensnennung nötig). EUR-Lex: kommerzielle
  Weiterverwendung erlaubt, Quellenangabe. Findok: laut Hilfe CC0, Zugriff aber über eine
  inoffizielle interne Schnittstelle → Risiko Stabilität/Datenbankschutz.
- **shrinkwrap.legal:** Bedingungen erlauben nur Nutzung über deren Browser-Erweiterungen,
  API nur auf Anfrage, keine Lizenz für Inhalte → pausiert (Umgebungsvariable
  `RIS_NAVIGATOR_SHRINKWRAP=1` zum Einschalten).
- **Abhängigkeiten:** alle permissiv (MIT, BSD, Apache, ISC u. ä.), kein Copyleft;
  Lizenztexte müssen mitgeliefert werden.
- **Name:** RIS-OGD-FAQ bittet, keinen Zusammenhang mit offiziellen Angeboten des Bundes
  nahezulegen.
- **Web-App (Einschätzung 20.11.2026, nicht rechtlich geprüft):** Inhalte über einen eigenen
  Server weiterzugeben ist bei RIS/Parlament (CC BY 4.0) und EUR-Lex durch die Lizenzen gedeckt,
  Namensnennung bleibt Pflicht. Bei Findok ist der Server-Zugriff auf die inoffizielle
  Schnittstelle heikler als bei der Desktop-App (eine IP, mehr Last, wirkt wie ein Spiegel) →
  ausdrücklich anfragen (1.6). Neu sind Pflichten als Online-Dienst: Konten und Nutzerdaten am
  Server (DSGVO, AV-Vertrag, Löschung/Export), AGB, Betrieb/Verfügbarkeit, laufende Server-Kosten.
- **Markt:** Inhalte sind gratis (RIS) → verkauft wird Tempo und Bedienung. Große
  Datenbanken (RDB, Lexis, Linde) verkaufen Kommentare/Literatur; die App ergänzt sie.
  Studierende haben Uni-Zugänge → keine Hauptzielgruppe. Stärkste Haken: Quick Search,
  Fassungsvergleich/Watchlist, Findok-Richtlinien mit Randzahl, EU-Recht mit EuGH.

## Notizen

(Abweichungen, Erkenntnisse, offene Fragen je Schritt hier eintragen.)

- **0.3 (18.11.2026):** `docs/PRICING.md` als Entwurf erstellt (Agent-Teil). E4 eingetragen,
  konkrete Preise noch offen → Kästchen erst abhaken, wenn du die Testpreise bestätigst.
- **0.4 (18.11.2026):** E5–E10 eingetragen. Folge aus E8 („im Abo, ich zahle“): Jev braucht vor
  dem Launch einen eigenen Proxy-Server (Key serverseitig, Lizenzprüfung, Rate-Limit pro
  Lizenz) – jetzt eigener Schritt **3.2a**. Bis dahin
  Jev in der Beta abschalten oder Beta-Proxy. Folge aus E7: Quellenhinweise/Lizenz nur Desktop.
- **1.2a (19.11.2026):** v1 (5 illustrative Entwürfe) verworfen: zu beliebig. v2 nach Analyse
  guter App-Icons (`docs/marketing/icon/ANALYSE.md`): 3 minimalistische Konzepte, Vorschau
  `vorschau.html`/`vorschau.png`. Empfehlung: 1 Schrägstrich. Wartet auf deine Wahl.
- **1.2a (20.11.2026):** Gewählt: **v4 – geometrisches § mit Bernstein-Schrägstrich** (bewusste
  Abweichung von „kein § als einziges Motiv“: Logo soll sofort „Recht“ sagen; das § ist eigen
  gebaut, der `/` macht es unverwechselbar). Alle Formate in `docs/marketing/assets/`
  (Übersicht dort im README), Generator `docs/marketing/icon/export_assets.py`;
  `apps/desktop/build/icon.png|.icns|.ico` ersetzt, `make-icon.py` entfernt.
  Offen: im gebauten Paket am mac prüfen (Dock hell/dunkel, Finder, Installer), Markencheck
  zusammen mit E1, Platzhalter-Name „RIS Navigator“ in `site.webmanifest` ersetzen.
- **0.3/0.4 (20.11.2026):** Testpreise bestätigt (12 €/Monat, 120 €/Jahr, Kanzlei ~100 €/Platz/Jahr),
  0.3 und 0.4 abgehakt.
- **0.1 (20.11.2026):** Zwei Runden Namensvorschläge verworfen (Normblick, Querlex, Normsprung,
  Lexflink; Randzahl, Glosse, Rubrum). Gewünscht: andere Richtung (Kunstwort, englisch oder vom
  Logo her) – Richtung noch offen. Domain-Check: .com per Verisign-whois, .at per DNS (nic.at-whois
  drosselt nach ~30 Anfragen).
- **0.2 (20.11.2026):** E3 = Einzelunternehmen (geplant). Kästchen bleibt offen bis Gewerbeschein,
  Steuer-Setup (Kleinunternehmerregelung, SVS) und Bankkonto geklärt sind.
- **0.1 (20.11.2026):** Name **LexNav** gewählt. Websuche: kein bestehendes Rechtsprodukt dieses
  Namens. Risiko: „Lex“-Präfix nahe LexisNexis → Markenrecherche Klassen 9/42 (see.ip, TMview)
  vor dem Domainkauf. Domains: lexnav.at frei (DNS), lexnav.com belegt (Dynadot, keine Website),
  lexnavapp.com/getlexnav.com frei. Kästchen offen bis Markencheck ok und Domain gekauft.
- **1.1 (20.11.2026):** Pause committet. UI-Reste ausgebaut: Desktop (Taste `s` außerhalb des
  Vergleichs, Menüeintrag, Tab „Zusammenfassung“ → rechte Leiste zeigt nur noch „Verweise“),
  TUI (Taste, Panel, Hilfe), README. Kern-Modul `shrinkwrap.py` bleibt mit Schalter
  `RIS_NAVIGATOR_SHRINKWRAP=1` (für eine spätere Lizenz, 8.3), auch die Gesetzesauflösung fragt
  shrinkwrap nur mit Schalter, sonst nur RIS. Test `tests/test_shrinkwrap.py`. Nicht in der
  laufenden App am mac angeschaut (nur Typecheck/Unit-Tests).
- **1.2 (20.11.2026):** App heißt LexNav (productName/appId `at.lexnav.desktop`, Fenster, Menü,
  README, Webmanifest, TUI-Titel). Name/Domain zentral in `apps/desktop/src/shared/brand.ts`.
  Fenster-/Repo-Zustand wird einmal aus dem alten userData-Ordner „RIS Navigator“ übernommen.
  Im gebauten Paket nur noch interne Reste (`OLD_PRODUCT` für die Migration, npm-Paketname,
  `RIS_NAVIGATOR_*`-Variablen, Datenpfad `~/.local/share/ris-navigator`).
- **1.2a (20.11.2026):** Paket am Mac gebaut: `LexNav.app`, Icon = `build/icon.icns` (aus dem
  Paket gerendert und angesehen). Dunkles Squircle → im hellen und dunklen Dock sichtbar.
  Markencheck verschoben auf 7.0 (mit Domain).
- **1.3 (20.11.2026):** Über-Dialog (Menü „Über LexNav“, Befehl `about`), Einstellungen →
  Datenquellen, Statusleiste „Quelle: …“ je Dokument (RIS/Parlament/EU/Findok),
  Willkommensdialog beim ersten Start. Texte zentral in `src/shared/legal.ts`, Test
  `test/legal.test.ts`. Am Mac in der laufenden App angesehen (Screenshots: Startdialog, Über,
  Einstellungen, DSGVO mit „Quelle: © Europäische Union“). TUI nicht angepasst (E7).
- **1.4 (20.11.2026):** `ris_core/useragent.py`: `LexNav/<Version> (+https://lexnav.at/bot)`,
  `grep Mozilla packages/` leer, Netztests 19/19 grün (kein Block durch Findok/EUR-Lex).
  Seite `/bot` folgt mit der Landingpage (5.2/7.0).
- **1.5 (20.11.2026):** `scripts/third_party_notices.py` (Vite-Plugin
  `apps/desktop/scripts/bundled-packages.ts` liefert die wirklich gebündelten npm-Pakete):
  82 npm (MIT/ISC/0BSD/Apache), 7 Python (BSD/MIT/MPL-2.0 certifi/PSF), Electron. `pnpm package`
  bzw. `pnpm dist` brechen bei nicht erlaubter Lizenz ab; Datei + `LICENSES.chromium.html` liegen
  in `Contents/Resources`, Über → Drittlizenzen öffnet sie. Python selbst (PSF) und PyInstaller
  kommen mit 2.1 dazu → dort Skript erweitern. Go-Module entfallen (E7).
- **1.6 (20.11.2026):** Entwürfe an BKA (ris.it@bka.gv.at) und BMF Findok in
  `docs/legal/MAILS.md`. Offen (du): Findok-Kontaktadresse prüfen, Zahlen einsetzen, abschicken,
  Antworten ablegen. 14-Tage-Frist für Gate 1 läuft ab dem Versand.
- **1.7 (20.11.2026):** Entwürfe `docs/legal/EULA.md`, `DATENSCHUTZ.md`, `IMPRESSUM.md`
  (Platzhalter `[[…]]` bis Gewerbe/0.2). EULA in der App eingebettet, Zustimmung beim ersten
  Start in ris.db (`eula_accepted`, `EULA_VERSION` in `legal.ts`). `LICENSE` proprietär,
  `license` in package.json (UNLICENSED, private) und pyproject (LicenseRef-Proprietary).
  Offen (du): Prüfung durch Anwalt/WKO-Generator; dafür braucht es die Daten aus 0.2.
- **Gate 1 (20.11.2026):** Alles für Agenten Machbare erledigt. Offen nur 👤: Mails aus 1.6
  senden (dann 14 Tage warten bzw. Antworten), Rechtstexte prüfen lassen. Phase 2 kann technisch
  schon beginnen (2.1, 2.2, 2.6 hängen nicht davon ab); vor dem ersten Verkauf muss Gate 1 zu sein.
- **Hold (20.11.2026, deine Entscheidung):** Domain erst kaufen, wenn das Produkt fertig ist
  (letzter Schritt vor 7.1). Gewerbeanmeldung/Steuer/Bankkonto ebenfalls später. Folgen:
  - Agenten verwenden `lexnav.at` schon jetzt (User-Agent 1.4, Links, Texte). Risiko: Domain kann
    bis zum Kauf jemand anderer registrieren → dann Name/Domain an einer Stelle tauschen.
  - Markencheck (see.ip/TMview) trotzdem vor viel Marketing-Material (Phase 5) machen.
  - 0.2 muss vor **3.1** (Paddle verlangt Firma/Gewerbe, Bankkonto) und vor **2.3/2.4**
    (Apple Developer/Code-Signing auf Firma oder Person) erledigt sein, Impressum (1.7) braucht
    die Gewerbedaten → dort Platzhalter.
  - Neuer Schritt **7.0**: Domain(s) kaufen, DNS auf Landingpage, Mail `support@`.
- **Web-App (20.11.2026, deine Entscheidung E11):** LexNav kommt auch als Web-App für Browser am
  Desktop und am Handy. Neu: Phase **2W** (W.1–W.8, Gate 2W) zwischen Phase 2 und 3, Entscheidungen
  E12–E15 als Vorschläge (in W.1 entscheiden), E6 ergänzt. Angepasst: 1.3, 1.5, 1.6 (Mails vor dem
  Versand um den Server-Zugriff ergänzen), 1.7 (AGB, Datenschutz für Konten/Server), Gate 1, 2.6,
  3.2, 3.2a, 3.3, Gate 3, 4.1–4.3, 4.5, 5.2, 5.3, 6.1, 6.2, 6.4, 7.0, 7.1, 7.3, 8.3, Hintergrund.
  Bereits abgehakte Schritte (1.3, 1.5) bleiben abgehakt; ihr Web-Teil kommt mit W.2.
  Noch nicht angepasst: `docs/PRICING.md` (Web-Spalte, Free ohne Konto), `docs/legal/MAILS.md`,
  `DATENSCHUTZ.md` – das geschieht in W.1 bzw. vor dem Versand der Mails.
- **W.1 (20.11.2026):** E12–E15 entschieden und eingetragen (Vorschläge angenommen; E13 nur
  Mail-Link, Passkey nicht zum Start). `docs/WEBAPP.md`: Zielbild-Skizze Browser ↔ Server ↔
  RIS/Findok/EUR-Lex/Parlament, Vergleich (a)/(b)/(c) → (a). Geprüft: RIS-API sendet CORS `*`,
  Findok/EUR-Lex/Parlament nicht → (b) bräuchte ohnehin einen Proxy. Hoster-Empfehlung Hetzner
  (DE), SQLite (gemeinsamer `cache.db` + `users/<konto-id>.db` + `accounts.db`) statt Postgres
  bis ein Server nicht mehr reicht, eigener Mail-Link-Login (Token 15 min, einmalig, Hash; Cookie
  `__Host-`, 30 Tage), Mail über EU-Anbieter (Brevo/Mailjet). Kosten ~15 €/Monat bei 100,
  ~20–45 €/Monat bei 1 000 aktiven Nutzern (ohne Jev/Paddle/Domain). Free ohne Konto:
  Richtwert 200 Anfragen/Tag je IP (IPv6 je /64), nur im Speicher. Free/Pro-Schalter bleibt bis
  Phase 3 aus. `docs/PRICING.md` um Abschnitt „Web“ ergänzt. Für W.3 vermerkt: `Store` und
  `watch` (direkt über `store.db`) trennen, ein HTTP-Client je Quelle für den ganzen Server,
  `DOC_CACHE` je Verbindung verkleinern. Noch offen: `docs/legal/MAILS.md` (vor dem Versand, 1.6)
  und `DATENSCHUTZ.md`/AGB (W.4) um Server/Konten ergänzen.
- **W.3 (20.11.2026):** `ris_core.web` (Starlette + uvicorn): `/rpc` (WebSocket, Protokoll wie
  `serve()`, Origin-Prüfung), `/health`, statischer Web-Build aus `LEXNAV_WEB_DIR`. Allow-Liste
  `WEB_OPS` (ohne `remember_law`, `set_setting` nur UI-Schlüssel, `hello` verrät keinen Pfad).
  `Store(user.db, shared=cache.db)`: gemeinsamer Cache der Rechtsdaten als angehängte
  Datenbank, Nutzerdaten je Konto in `users/<id>.db`, ohne Konto nur im Speicher (Ops, die
  speichern, → „Konto nötig“). Ein HTTP-Client für den ganzen Server (`net` aus 4.x: Limit
  je Host + Backoff; dazu Schutz auf feste https-Hosts und 5 Abrufe/s je Host). Limits:
  Tageslimit je IP (IPv6 /64, 200) und je Konto (2000), Verbindungen gesamt/je IP, Nachrichtengröße,
  `DOC_CACHE` 50. Konfiguration nur über `LEXNAV_*`-Variablen. Konten (W.4) hängen über
  `create_app(resolve_account=…)` ein. Test: zwei Konten parallel ohne Datenmischung
  (`tests/test_web.py`). Last-Test `scripts/loadtest_web.py`, Log `docs/logs/w3-loadtest.log`:
  50 Nutzer/150 Suchen, je Quelle max. 1 parallel, max. 6 Abrufe/s (Grenze 4 bzw. 5+1). Alle
  Kern-Tests grün (236). Wheel-Installation in sauberer venv + `/health` geprüft. **Nicht
  geprüft:** `docker build` (auf diesem Rechner kein Docker-Zugriff) → in CI/bei QA bauen.
