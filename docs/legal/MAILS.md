# Mails an die Datenquellen-Betreiber (Schritt 1.6) – Entwürfe

**Du schickst sie ab** (von deiner Adresse; sobald vorhanden von `support@lexnav.at`).
Platzhalter `[[…]]` ausfüllen. Antworten als `antwort-<stelle>-<datum>.md` in diesem Ordner
ablegen und das Datum im Plan unter 1.6 notieren. Gate 1: Antworten da oder 14 Tage verstrichen.

Zahlen für „erwartete Last“ sind Schätzungen aus dem Code (Stand 20.11.2026): Die App lädt nur,
was jemand öffnet oder sucht, plus wenige Nachbar-Abschnitte im Voraus; Dokumente werden lokal
zwischengespeichert und nicht erneut geladen. Vor dem Senden mit Schritt 4.3 (Lastbegrenzung)
abgleichen, falls der schon umgesetzt ist.

---

## 1. Bundeskanzleramt – RIS (OGD)

**An:** ris.it@bka.gv.at
**Betreff:** Information zur Nutzung der RIS-OGD-Schnittstelle durch die Desktop-App „LexNav“

Sehr geehrte Damen und Herren,

wie in den FAQ zu RIS OGD erbeten, informiere ich Sie über eine geplante Nutzung der
Schnittstelle (OGD v2.6):

- **Was:** „LexNav“ ist eine Desktop-App (macOS, Windows), mit der Juristinnen und Juristen sowie
  Steuerberaterinnen und Steuerberater Bundesrecht, Judikatur und BGBl schnell finden und lesen.
  Die Inhalte werden live über die OGD-Schnittstelle abgerufen. Ein kostenpflichtiges Abo
  schaltet Zusatzfunktionen frei (z. B. Fassungsvergleich); die Rechtsdaten selbst verkaufen wir
  nicht.
- **Quellenangabe:** In der App steht „Datenquelle: RIS – Rechtsinformationssystem des Bundes,
  CC BY 4.0“ mit Link (Über-Dialog, Einstellungen, Statusleiste beim offenen Dokument) sowie der
  Hinweis, dass die App inoffiziell ist und nur die Kundmachungen im RIS rechtsverbindlich sind.
  Name und Logo erwecken keinen Eindruck eines Angebots des Bundes.
- **Last:** Abrufe nur auf Aktion der Nutzerin bzw. des Nutzers (Suche, Öffnen eines Gesetzes,
  Nachladen beim Scrollen), höchstens [[4]] gleichzeitige Anfragen je Installation, Backoff bei
  Fehlern, lokaler Cache – ein einmal geladenes Dokument wird nicht erneut abgerufen. Zum Start
  erwarten wir [[50–200]] Installationen mit geschätzt [[100–300]] Anfragen je aktivem Nutzer und
  Tag.
- **Kennung:** User-Agent `LexNav/<Version> (+https://lexnav.at/bot)`; die Seite nennt Zweck und
  Kontakt.

Falls Sie Wünsche zu Abrufzeiten, Lastgrenzen oder zur Quellenangabe haben, setzen wir sie gern
um. Ich bitte außerdem um einen kurzen Hinweis, falls Änderungen an der Schnittstelle geplant
sind.

Mit freundlichen Grüßen
[[Name]]
[[Kontakt]]

---

## 2. Bundesministerium für Finanzen – Findok

**An:** [[Kontaktadresse laut Findok-Impressum bzw. bmf.gv.at – vor dem Senden prüfen]]
**Betreff:** Anfrage zur Nutzung der Findok-Daten in der Desktop-App „LexNav“

Sehr geehrte Damen und Herren,

ich entwickle die Desktop-App „LexNav“ (macOS, Windows), mit der Steuerberaterinnen und
Steuerberater sowie Juristinnen und Juristen österreichisches Recht schnell finden und lesen.
Ein Teil davon ist die Findok: Richtlinien mit Randzahl (z. B. „EStR Rz 102“), BFG-Entscheidungen
und Erlässe. Ein kostenpflichtiges Abo schaltet Zusatzfunktionen frei; die Inhalte selbst
verkaufen wir nicht.

Laut Findok-Hilfe stehen die Inhalte unter CC0. Technisch ruft die App derzeit dieselbe
Schnittstelle ab, die die Findok-Weboberfläche verwendet (`findok.bmf.gv.at/findok/api/…`), nur
auf Aktion der Nutzerin bzw. des Nutzers, mit lokalem Cache und höchstens [[4]] gleichzeitigen
Anfragen je Installation. Kennung: User-Agent `LexNav/<Version> (+https://lexnav.at/bot)`.
In der App steht „Quelle: BMF Findok“ und der Hinweis, dass es sich um kein Angebot des BMF
handelt.

Meine Fragen:

1. Ist diese Nutzung für Sie in Ordnung, oder gibt es eine offizielle Schnittstelle bzw.
   einen Datenexport, den wir stattdessen verwenden sollen?
2. Gibt es Vorgaben zu Last, Abrufzeiten oder zur Quellenangabe?

Sollten Sie die Nutzung nicht wünschen, verlinkt die App stattdessen nur auf die Findok im
Browser.

Mit freundlichen Grüßen
[[Name]]
[[Kontakt]]

---

## 3. shrinkwrap.legal

Entfällt (E9 = weglassen).
