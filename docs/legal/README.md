# Rechtstexte (Entwürfe, Schritt 1.7)

**Status: Entwurf, nicht geprüft.** Vor dem Verkauf von Anwalt/Rechtsberatung prüfen lassen
(oder WKO-Generator für Impressum/Datenschutz). Platzhalter `[[…]]` füllen, sobald Gewerbe (0.2)
angemeldet ist.

| Datei | Zweck | wo sichtbar |
|---|---|---|
| [EULA.md](EULA.md) | Nutzungsbedingungen / Lizenz | App: erster Start (Zustimmung), Über-Dialog; Website |
| [DATENSCHUTZ.md](DATENSCHUTZ.md) | Datenschutzerklärung (DSGVO) | Website, Link im Über-Dialog |
| [IMPRESSUM.md](IMPRESSUM.md) | § 5 ECG, § 25 MedienG | Website |
| [MAILS.md](MAILS.md) | Entwürfe an Datenquellen-Betreiber (Schritt 1.6) | – |

Die EULA ist in der App eingebettet (`apps/desktop/src/shared/legal.ts` importiert `EULA.md`).
Ändert sich ihr Inhalt wesentlich: `EULA_VERSION` dort erhöhen → Nutzer stimmen beim nächsten
Start erneut zu. Antworten der Betreiber (1.6) hier als `antwort-<stelle>-<datum>.md` ablegen.
