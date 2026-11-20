# Preis- und Funktionsschnitt (Entwurf)

Stand: 18.11.2026 · Schritt 0.3 aus [LAUNCH-PLAN.md](LAUNCH-PLAN.md) · **Entwurf, Preise legst du
fest** (E4). Endgültig erst nach der Beta (Schritt 6.4). Quelle der Funktionsliste: README,
[DESKTOP-PARITY.md](DESKTOP-PARITY.md), [TUI-PARITY.md](TUI-PARITY.md).

## Grundsatz

- **Free muss allein nützlich sein**: schneller als das RIS beim Finden und Lesen. Wer nur
  nachschlägt, soll nie an eine Sperre stoßen. Free ist der Werbeträger (Mundpropaganda unter
  Konzipienten/Steuerberatung).
- **Pro verkauft Arbeitszeit bei wiederkehrender Arbeit**: Änderungen verfolgen, Fassungen
  vergleichen, Material sammeln und wiederfinden, Findok-Richtlinien und EU-Recht samt
  Rechtsprechung an einem Ort.
- **Keine Datenverluste beim Herabstufen**: Was in Pro angelegt wurde (Markierungen, Projekte,
  Watchlist), bleibt in Free sichtbar und exportierbar, nur nicht mehr bearbeitbar/erweiterbar.
- Der Schnitt liegt technisch an **einer** Stelle (`features.ts`, Schritt 3.2). Gesperrt wird im
  Main-Prozess/in der Oberfläche, nicht in der Bridge – die Bridge bleibt gleich für TUI und
  Desktop.

## Funktionen

Legende: ✅ enthalten · 🔒 nur Pro · 👁 in Free nur lesen (vorhandene Daten bleiben sichtbar) ·
— entfällt zum Start.

### Finden

| Funktion | Taste | Free | Pro | Begründung |
|---|---|:-:|:-:|---|
| Quick Search: Normen (`533 abgb`, `art 7 b-vg`), Gesetz mit Inhaltsverzeichnis | `/` `⌘K` | ✅ | ✅ | Kernversprechen, muss jeder sofort erleben |
| Quick Search: Entscheidungen per GZ/ECLI, Rechtssätze, BGBl | `/` | ✅ | ✅ | Nachschlagen, gratis im RIS → muss gratis bleiben |
| Live-Deutung mit Typ-Badge, Suchverlauf | – | ✅ | ✅ | Bedienkomfort, zeigt den Unterschied zum RIS |
| Volltextsuche RIS | `/` | ✅ | ✅ | |
| Regierungsvorlagen (Parlament) öffnen | `/` | ✅ | ✅ | Seltener gebraucht, kein Kaufgrund allein |
| Judikatur zu einer Norm (`jud zu 879 abgb`, `J`) | `J` | 🔒 | ✅ | starker Arbeitsnutzen, im RIS umständlich |
| Findok: Richtlinien mit Randzahl (`estr rz 102`), BFG/BMF per GZ, Volltext | `/` | 🔒 | ✅ | Haken für Steuerberatung (E10); siehe Risiko Findok unten |
| EU-Recht: Artikel, Rechtsakte, Verträge, EuGH/EuG, CELEX, Erwägungsgründe | `/` | 🔒 | ✅ | Haken „alles an einem Ort“ |
| KI-Suche (Jev): freie Eingaben wie `kündigungsfrist angestellte` | – | 🔒 | ✅ | E8: im Pro-Abo über eigenen Proxy (Key nur am Server); Free bekommt Regeln + Volltext |

### Lesen

| Funktion | Taste | Free | Pro | Begründung |
|---|---|:-:|:-:|---|
| Reader: ganzes Gesetz als ein Textstrom, Nachladen beim Scrollen | – | ✅ | ✅ | Kern |
| Inhaltsverzeichnis, folgt dem Cursor | `⌘B` | ✅ | ✅ | |
| Sprung zu Bestimmung | `⌘L` `Strg+G` | ✅ | ✅ | |
| Suche im ganzen Dokument | `⌘F` `Strg+F` | ✅ | ✅ | im Plan ausdrücklich Free |
| Nächster/voriger §, Seite vor/zurück | `n` `p` | ✅ | ✅ | |
| Im Browser öffnen | `o` | ✅ | ✅ | |
| Zitat kopieren (`§ 879 ABGB idF BGBl 1992/275`) | `y` | ✅ | ✅ | kleiner Komfort, wirbt bei jedem Einfügen in einen Schriftsatz |
| Hell/dunkel, Leseschrift, Textbreite | `Strg+T` | ✅ | ✅ | |
| Split-Ansicht (zwei Dokumente nebeneinander) | `t` `⇧⌘D` | 🔒 | ✅ | Arbeitsmodus, nicht Nachschlagen |
| Verweise: „geändert durch BGBl …“ → BGBl → RV, rechte Leiste „Verweise“ | `r` | 🔒 | ✅ | Änderungsgeschichte = Pro-Thema |
| Entscheidungs-Zusammenfassung (shrinkwrap.legal) | `s` | — | — | E9: entfällt |

### Fassungen und Änderungen

| Funktion | Taste | Free | Pro | Begründung |
|---|---|:-:|:-:|---|
| Hinweis „geändert durch BGBl … (in Kraft …)“ an der Bestimmung | – | ✅ | ✅ | macht neugierig auf Pro, kostet nichts |
| Fassungen eines § anzeigen und öffnen | `f` | 🔒 | ✅ | |
| Fassungsvergleich mit der geltenden, side-by-side ↔ Markup | `c` `s` | 🔒 | ✅ | stärkster Pro-Haken laut Bewertung |
| Diff zur vorigen Fassung | `d` | 🔒 | ✅ | |
| Ganzes Gesetz zum Stichtag | `D` | 🔒 | ✅ | |
| Watchlist (§ oder Gesetz beobachten, „● n geändert“, Diff) | `W` `Strg+W` | 🔒 · 👁 | ✅ | wiederkehrender Nutzen → Abo-Begründung |

### Sammeln und Wiederfinden

| Funktion | Taste | Free | Pro | Begründung |
|---|---|:-:|:-:|---|
| Markierungen (4 Farben, Notiz), überstehen Novellen | `v` `1–4` | 🔒 · 👁 | ✅ | |
| Markierungsübersicht | `m` | 🔒 · 👁 | ✅ | |
| Griffband (Register) | `+` `⌥1–9` | 🔒 · 👁 | ✅ | siehe Variante B |
| Projekte (mehrere Griffbänder) | `⌘P` | 🔒 · 👁 | ✅ | |
| „Zuletzt gesucht“ in der Seitenleiste | – | ✅ | ✅ | Verlauf ist Grundkomfort |
| Export/Import (JSON, Schritt 4.5) | – | ✅ | ✅ | Export immer erlaubt (kein Lock-in, DSGVO-Datenportabilität) |

### Variante B (zum Abwägen)

Statt Griffband und Markierungen ganz zu sperren: **Free mit Obergrenze** – 1 Projekt, 5 Register,
20 Markierungen. Vorteil: Nutzer gewöhnen sich an den Arbeitsablauf und stoßen bei echtem
Gebrauch an die Grenze (bessere Umwandlung). Nachteil: mehr Logik, weniger klarer Schnitt.
Empfehlung: in der Beta (Pro für alle) messen, wie viele Register/Markierungen aktive Nutzer
anlegen, dann entscheiden (Schritt 6.4).

## Web (E11, E15)

Gleicher Schnitt wie Desktop, dazu die Stufe **ohne Konto** (Details: [WEBAPP.md](WEBAPP.md)):

| | Web ohne Konto | Web mit Konto, Free | Web mit Konto, Pro |
|---|:-:|:-:|:-:|
| Free-Funktionen „Finden“ und „Lesen“ (✅-Spalte Free oben) | ✅ mit Tageslimit je IP | ✅ | ✅ |
| Verlauf über Sitzungen hinweg | – | ✅ | ✅ |
| Markierungen, Projekte/Griffband, Watchlist (gespeichert am Server) | – | 🔒 · 👁 wie Desktop | ✅ |
| Pro-Funktionen (🔒 oben) | – | 🔒 | ✅ |

- Ein Abo gilt für Web **und** Desktop (E13), Pro hängt am Konto (Phase 3).
- Bis Phase 3 ist der Free/Pro-Schalter aus: Mit Konto sind im Web alle Funktionen frei (wie die
  Beta). Gesperrt wird dann am Server, nicht im Browser.
- Tageslimit ohne Konto: Richtwert 200 Anfragen/Tag je IP, in der Beta messen, in 6.4 bestätigen
  oder einschränken.

## Pakete und Preise

Modell entschieden (E4: Freemium-Abo, monatlich/jährlich + Kanzlei nach Absprache). **Testpreise
bestätigt am 20.11.2026**, endgültig erst nach der Beta (6.4). Alle Preise netto zzgl. USt; der Merchant of
Record (E5) weist die Steuer je Land aus.

| Paket | Inhalt | Testpreis |
|---|---|---|
| Free | Tabellen oben, ✅-Spalte Free | 0 € |
| Pro monatlich | alles | 12 € / Monat |
| Pro jährlich | alles, ~2 Monate gratis | 120 € / Jahr |
| Kanzlei | kanzleiweite Lizenz, eine Rechnung, Plätze frei verschiebbar | nach Absprache (E4); Orientierung ~100 € / Platz / Jahr |
| Testphase | Pro 14 Tage, ohne Zahlungsdaten, **1× pro Organisation** (E4) | – |
| Beta | Pro gratis per Beta-Schlüssel, läuft 30 Tage nach 1.0 ab, danach 50 % im 1. Jahr | – |

Einmalkauf (z. B. 199 € „Version 1.x auf Lebenszeit“) nur, falls in der Beta mehrere Nutzer
Abos ablehnen. Problem: laufende Kosten (Wartung der Schnittstellen-Anbindung bei
RIS-/Findok-/EUR-Lex-Änderungen) passen schlecht zu einem Einmalpreis.

Aktivierungen: 3 Geräte je Lizenz (Plan 3.1). Offline-Kulanz 14 Tage (Plan 3.2).

## Offene Punkte

- **Findok-Risiko:** Wird Findok nach der Anfrage (Schritt 1.6) abgeschaltet oder auf Links
  reduziert, fällt ein Haken für Steuerberatung weg. Dann E10 prüfen und Pro-Wert neu bewerten.
- **Zielgruppe Studierende:** keine Hauptzielgruppe (Uni-Zugänge). Optional später:
  Studierenden-Rabatt, nicht zum Start.
- **TUI** (E7: vorerst nicht angeboten): kein Schnitt nötig. Falls später mitverkauft: Sperre in
  der TUI selbst (Go), nicht in der Bridge.
- **„1× pro Organisation“** lässt sich technisch nur annähern: Paddle-Test je Kunden-Mail/
  Firmen-Domain + Geräte-ID; bei Kanzleien über die Absprache. Kein Wettrüsten (Plan 3.2).
- **Jev-Kosten** (E8) fließen in den Pro-Preis ein: Kosten je Anfrage × erwartete Anfragen je
  Nutzer in der Beta messen, Rate-Limit pro Lizenz.
- Preise und Schnitt in Schritt 6.4 mit Zahlungsbereitschaft aus den Beta-Gesprächen abgleichen.
