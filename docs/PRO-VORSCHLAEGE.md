# LexNav für den professionellen Einsatz: Umsetzungsvorschläge

Stand: 14.12.2026. Grundlage: Analyse von Code, README, `PLAN.md`, `docs/LAUNCH-PLAN.md`,
`docs/PRICING.md` und den Parity-Docs.

**So geht's:** Kästchen anhaken (`[ ]` → `[x]`) für alles, was umgesetzt werden soll. Bei
Entscheidungsfragen genau eine Option anhaken. Kommentare direkt unter den Punkt schreiben.
Aufwand grob: **S** = Stunden bis 1 Tag · **M** = einige Tage · **L** = 1–3 Wochen · **XL** = mehr.

---

## A. Grundsatzentscheidungen

### A1. Geschäftsmodell (eine Option)
- [ ] Open Source (MIT), alles gratis – wie seit 0.4.0
- [ ] Open Core: App MIT, bezahlte Zusatzdienste (z. B. KI-Proxy, Sync, Kanzlei-Support)
- [ ] Zurück zu Freemium/Pro wie in `docs/PRICING.md` (Lizenz wieder proprietär)

### A2. Plattformen (mehrere möglich)
- [ ] Desktop macOS
- [ ] Desktop Windows
- [ ] Desktop Linux
- [ ] Web-App (Browser, PWA)
- [ ] Terminal-App (Go-TUI)

### A3. Kern
- [ ] TS-Kern fertigstellen (K.2–K.8 aus `docs/TS-CORE.md`), danach Python-Kern löschen **(XL)**
- [ ] Python-Kern behalten, TS-Kern nur für Desktop (zwei Kerne dauerhaft pflegen)

---

## B. Aufräumen und Fokus

- [ ] **B1** Go-TUI einfrieren: aus CI und Parity-Pflicht nehmen, README-Hinweis „nicht gepflegt“ **(S)**
- [ ] **B2** Go-TUI ganz entfernen (`apps/tui`, `docs/TUI-PARITY.md`, TUI-Kopplung der Settings wie `split` im TUI-Format) **(M)**
- [ ] **B3** shrinkwrap komplett entfernen (`shrinkwrap.py`, Op `summary`, `test_shrinkwrap.py`, TS-Pendant) **(S)**
- [ ] **B4** Nur einen KI-Fallback behalten – welchen? `[ ]` Jev/TypeSafe `[ ]` Claude (`llm.py`) `[ ]` keinen, KI ganz raus **(S)**
- [ ] **B5** Interne Dateien aus dem Repo: `bug-review/`, `docs/private/`, `docs/PAPERCLIP.md` **(S)**
- [ ] **B6** Veraltete Planungs-Docs anpassen oder archivieren: `docs/PRICING.md`, `docs/LAUNCH-PLAN.md`, `PLAN.md` (an A1 ausrichten) **(S)**
- [ ] **B7** Web-Betriebsapparat einfrieren, bis A2 entschieden ist (Tailnet-Preview-Skripte, `tests/test_preview_*`, Vercel-Demo) **(S)**
- [ ] **B8** Web-Betriebsapparat verschlanken: ein Hosting-Weg statt Tailnet-Preview **und** Vercel-Demo **(M)**

---

## C. Fundament für den Profi-Einsatz

### Verlässlichkeit
- [ ] **C1** „Stand“ an jedem Dokument anzeigen: abgerufen am, Fassung gültig ab/bis, Quelle **(M)**
- [ ] **C2** Cache-Regeln für die geltende Fassung verschärfen: TOC heute bis 7 Tage alt (`service.py:25`); geltende Fassung bei jedem Öffnen günstig gegen RIS prüfen (z. B. Änderungsdatum), sonst Hinweis „möglicherweise veraltet“ **(M)**
- [ ] **C3** Knopf „Neu von der Quelle laden“ je Dokument/Gesetz **(S)**
- [ ] **C4** Künftige Fassungen und Übergangsbestimmungen prüfen und kennzeichnen („noch nicht in Kraft ab …“) **(M)**
- [ ] **C5** Warnung, wenn ein markierter Text nach einer Novelle nicht sicher wiedergefunden wurde **(S)**

### Vertrauen, Datenschutz, Verteilung
- [ ] **C6** KI-Fallback standardmäßig aus, mit ausdrücklicher Einwilligung und Hinweis zur Verschwiegenheit (Suchbegriffe gehen an Drittanbieter) **(S)**
- [ ] **C7** macOS: Apple Developer ID, Signierung und Notarisierung (ca. 99 $/Jahr) **(M)**
- [ ] **C8** Windows: Authenticode-Signatur (Zertifikat ca. 200–400 €/Jahr oder Azure Trusted Signing) **(M)**
- [ ] **C9** Windows-MSI und stille Installation für Kanzlei-IT **(M)**
- [ ] **C10** Datenpfad nach Plattform-Standard (`~/Library/Application Support/LexNav`, `%APPDATA%\LexNav`) mit Migration von `~/.local/share/ris-navigator` **(S)**
- [ ] **C11** Automatische lokale Sicherung der Nutzerdaten (täglich, rotierend) **(S)**

---

## D. Arbeit mit dem Text

- [ ] **D1** Notizen zu Markierungen anlegen, bearbeiten, durchsuchen (Spalte `note` existiert schon, Op und Oberfläche fehlen) **(M)**
- [ ] **D2** Markierungsfarben benennen (z. B. gelb = „wichtig“, rot = „prüfen“) **(S)**
- [ ] **D3** Drucken: Bestimmung, ganzes Gesetz, Fassung, Entscheidung, Fassungsvergleich – mit Fundstellenkopf, Stand, Seitenzahlen **(M)**
- [ ] **D4** PDF-Export markierter Bestimmungen mit oder ohne Markierungen/Notizen (PLAN Etappe 1) **(L)**
- [ ] **D5** Zitat mit Absatz/Ziffer/lit (`§ 879 Abs 2 Z 4 ABGB`) aus Auswahl oder Cursor-Absatz **(M)**
- [ ] **D6** Zitierformat wählbar: Kurzzitat, AZR-Vollzitat, mit amtlichem Link **(M)**
- [ ] **D7** „Kopieren mit Fundstelle“: Text plus Zitat, formatiert für Word **(S)**
- [ ] **D8** Entscheidungen zitieren mit ECLI und Rechtssatznummer (wahlweise) **(S)**
- [ ] **D9** Deep Links (`lexnav://…` bzw. Web-Link) auf Bestimmung und Fassung, zum Teilen mit Kollegen **(M)**
- [ ] **D10** Recherche-Exzerpt je Projekt als Markdown/Word: Stellen, Ausschnitte, Notizen, Links (PLAN Etappe 4) **(L)**

---

## E. Recherchetiefe

### Verweise und Navigation
- [ ] **E1** Anklickbare Verweise im Normtext („gemäß § 1295 ABGB“, „Art 7 B-VG“), mit Stichtag des Ausgangsdokuments, öffnen auch im Split **(L)**
- [ ] **E2** Verweise innerhalb desselben Gesetzes („nach Abs 2“, „§ 5 dieses Bundesgesetzes“) **(M)**
- [ ] **E3** Rückverweise: „Welche Bestimmungen verweisen auf diesen §?“ **(L)**

### Judikatur
- [ ] **E4** Filter nach Gericht, Zeitraum, Rechtssatz/Entscheidung **(M)**
- [ ] **E5** Mehr als 100 Treffer je Gericht, nachladen/blättern **(S)**
- [ ] **E6** Weitere Gerichte: LVwG, BFG, DSB, OLG/LG in RIS-Justiz (heute nur Justiz, VwGH, VfGH, BVwG – `history.py:608`) **(M)**
- [ ] **E7** Entscheidungen nach verbundenem Rechtssatz gruppieren **(M)**
- [ ] **E8** Judikatur zu einem bestimmten Absatz eingrenzen, soweit die Quelle das hergibt **(M)**

### Suche
- [ ] **E9** Erweiterte Suche (Formular): Volltext in Normen und Entscheidungen, Filter nach Rechtsbereich, Gericht, Datum, Norm, GZ **(L)**
- [ ] **E10** Suchergebnisse sortieren (Relevanz/Datum) und exportieren **(S)**
- [ ] **E11** Gespeicherte Suchen, optional mit Benachrichtigung bei neuen Treffern **(M)**

### Neue Quellen
- [ ] **E12** Konsolidiertes Landesrecht, alle neun Bundesländer (erst zwei beproben, dann skalieren) **(XL)**
- [ ] **E13** Landesgesetzblätter (LGBl) und Ansicht „Gesetzblätter“ BGBl/LGBl chronologisch (PLAN Etappe 3) **(L)**
- [ ] **E14** Weitere Parlamentsmaterialien: Ausschussberichte, Ministerialentwürfe/Begutachtung **(M)**
- [ ] **E15** Gemeinderecht (soweit im RIS) **(M)**

---

## F. Organisation und Team

- [ ] **F1** Konzepte vereinfachen: Projekt = Akte, Tabs = offene Dokumente, „Griffband“ entfällt als eigener Begriff **(L)**
- [ ] **F2** Notizen auf Projektebene (freier Text je Akte) **(S)**
- [ ] **F3** Projekt als Datei exportieren und importieren (PLAN Etappe 2) **(M)**
- [ ] **F4** Offline-Paket: Gesetze eines Projekts bewusst vollständig lokal vorhalten, Anzeige „offline verfügbar“ **(M)**
- [ ] **F5** Novellen-Radar: Watchlist um Ministerialentwurf, Regierungsvorlage, Kundmachung, Inkrafttreten erweitern **(L)**
- [ ] **F6** Benachrichtigungen bei Änderungen beobachteter Normen (System-Notification, optional Mail) **(M)**
- [ ] **F7** Sync zwischen Geräten (Desktop ↔ Desktop/Web) **(XL)**
- [ ] **F8** Projekte innerhalb der Kanzlei teilen (gemeinsame Akten, Rechte) **(XL)**

---

## G. Bedienung

- [ ] **G1** Einzeltasten-Kürzel (`j/k`, `v`, `1–4`, `n/p`, `g/G`) optional machen, Standard aus; Standardkürzel und Maus zuerst **(M)**
- [ ] **G2** Werkzeugleiste für häufige Aktionen (Markieren, Zitat, Fassungen, Judikatur, Drucken) **(M)**
- [ ] **G3** Palette entschlacken (z. B. 4 Theme-Befehle → 1 Einstellung) **(S)**
- [ ] **G4** Onboarding beim ersten Start: 3–4 Schritte mit echten Beispielen **(M)**
- [ ] **G5** Usability-Test mit 3–5 Juristen/Steuerberatern vor weiteren großen Features **(M)**

---

## H. Qualität

- [ ] **H1** Echte GUI-Tests am Mac/Windows (laut DESKTOP-PARITY ist kein Punkt an einer echten GUI geprüft) **(M)**
- [ ] **H2** Richtigkeits-Stichproben: geltende Fassung, Fassungsvergleich, Zitat gegen RIS-Web abgleichen, regelmäßig automatisiert (`network`-Tests) **(M)**
- [ ] **H3** Absturz- und Fehlerberichte auch im Desktop (opt-in, ohne Inhalte) **(M)**
- [ ] **H4** Release-Notes in der App anzeigen („Was ist neu“) **(S)**
