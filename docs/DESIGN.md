# ris-navigator – Design

Schneller Laptop-Zugang zum österreichischen RIS (OGD-API v2.6): Gesetze, Entscheidungen,
BGBl, Regierungsvorlagen. Native macOS-App und Terminal-App (TUI) mit gemeinsamem Kern.

## Repo-Layout (uv-Workspace)

```
packages/ris_core/      # gemeinsame Logik, keine UI
  api.py                # RIS-OGD-Client (httpx, async)
  xmlparse.py           # RIS-XML -> Blöcke (Überschrift, Absatz, Ziffer, …)
  query.py              # Quick-Search: Freitext -> präzise Anfrage(n) (regelbasiert)
  jev.py                # KI-Fallback für Freitext: Jev (TypeSafe), typisierte Fragen -> Query
  lawcatalog.py         # Gesetzeskatalog (Kürzel, Titel, Rechtsgebiet, Themen) für die Vorauswahl
  llm.py                # alter Claude-Fallback (RIS_NAVIGATOR_AI=claude)
  shrinkwrap.py         # KI-Zusammenfassungen von api.shrinkwrap.legal
  findok.py             # BMF Findok (Richtlinien, BFG, Erlässe) – JSON/SSE-API
  parlament.py          # Regierungsvorlagen (Parlament-API), betroffene Gesetze
  eurlex.py             # EU-Recht: CELEX-Regeln, Cellar-SPARQL, EU-HTML -> Artikel
  htmlblocks.py         # HTML (Findok, Parlament) -> Blöcke
  store.py              # SQLite: Cache, Gesetzes-Index, Markierungen, Projekte
  service.py            # Fassade: resolve(), open_law(), prefetch, …
apps/tui-textual/       # Textual-App (ris-tui), Referenz bis zur Parität
apps/macos/             # SwiftUI-Fenster, AppKit-Textansicht, Python-Brücke zum Kern
```

Die macOS-App startet einen mitgelieferten, dauerhaften Python-Prozess beim ersten Zugriff.
Die Oberfläche sendet asynchrone JSON-Anfragen über Pipes. Suche und Dokumentzugriffe
können abgebrochen werden. Beim Lesen lädt der Reader jeweils eine angrenzende Bestimmung,
sobald sie sich dem sichtbaren Bereich nähert. Der Text wird in die bestehende AppKit-Ansicht
eingefügt. Beim Einfügen oberhalb der Leseposition bleibt die sichtbare Zeile stehen.
Treffervorschauen bei der Gesetzessuche erscheinen in Gruppen,
während der Prozess weitere Bestimmungen durchsucht. Beide Oberflächen greifen direkt auf
dieselbe SQLite-Datenbank zu. Der App-Build bündelt den Kern unabhängig von der TUI.

## Quick Search – Prinzip

Der Nutzer tippt, was er im Kopf hat. Der Kern übersetzt das in **genaue** RIS-Anfragen
(keine breite Volltextsuche, wenn es sich vermeiden lässt):

| Eingabe | erkannt als | RIS-Anfrage |
|---|---|---|
| `533 abgb`, `§ 533 ABGB`, `abgb 533`, `§§ 1295 ff abgb` | Norm | Abkürzung -> Gesetzesnummer (gecacht), dann `BrKons&Gesetzesnummer=…&Abschnitt.Von/Bis=533` |
| `art 7 b-vg` | Norm (Artikel) | wie oben, `Abschnitt.Typ=Artikel` |
| `abgb` | Gesetz | Inhaltsverzeichnis des Gesetzes |
| `bgbl i 87/2015`, `BGBl. I Nr. 87/2015` | BGBl | Dokument-ID `BGBLA_2015_I_87` direkt (ab 2004), sonst `BgblAlt` |
| `4 Ob 8/25t`, `4Ob8/25t` | Geschäftszahl Justiz | `Judikatur&Applikation=Justiz&Geschaeftszahl=4Ob8/25t` |
| `Ra 2020/01/0001`, `Ro 2019/…` | GZ VwGH | `Applikation=Vwgh` |
| `G 123/2020`, `E 1234/2021`, `V 5/2022` | GZ VfGH | `Applikation=Vfgh` |
| `W123 2234567-1` | GZ BVwG | `Applikation=Bvwg` |
| `RS0014510` | Rechtssatz | `Rechtssatznummer=` |
| `ECLI:AT:OGH0002:…` | ECLI | Gericht aus ECLI, Suche nach GZ/ECLI |
| `rv erbrechts-änderungsgesetz` | Regierungsvorlage | `RegV&Titel=` |
| alles andere | Jev-Fallback | geschlossene Entscheidungen (Art, Gesetz, §, Gericht) -> präzise Anfrage; ohne Key: Volltextsuche |

Die Regeln sind deterministisch und offline; die KI ist nur Fallback und gibt nie direkt
Treffer aus, sondern nur Suchparameter, die dann gegen das RIS laufen.

Jev (TypeSafe, „System One“) beantwortet nur typisierte Fragen (Choice/Noul/Score) über einen
State und liefert kalibrierte Wahrscheinlichkeiten. Umsetzung nach den TypeSafe-Patterns:
*speculative fan-out* (alle Fragen in einem Request, Code ignoriert Unpassendes),
*companion Noul* statt „keine der Optionen“, *pre-parsed values* (§-Kandidaten per Regex, Jev
wählt nur aus), *routing by probability* (Schwelle auf der Wahrscheinlichkeit der Option, auf
die gehandelt wird; zusammengesetzt über das Minimum der Teilentscheidungen). Der State ist
klein (Eingabe + offenes Dokument + Griffband + zuletzt gesuchte Gesetze), weil irrelevanter
Kontext Jev laut Doku Genauigkeit kostet. Bei mehr als 255 Gesetzes-Kandidaten wäre eine
hierarchische Auswahl (erst Rechtsgebiet, dann Gesetz) nötig; mit dem jetzigen Katalog
(~190 Einträge, vorgefiltert auf ≤ 60) nicht.

Regierungsvorlagen mit Nummer (`RV 958 d.B. XXVII. GP`) kommen direkt aus der Parlament-API,
Titelsuche über die RV-Listen der letzten Gesetzgebungsperioden, ältere über RIS `RegV`.

## Gesetze lesen

* Beim Öffnen erscheint die Zielbestimmung, sobald ihr Text geladen ist. Der Reader ergänzt
  die Nachbarbestimmungen in beiden Richtungen, während das Inhaltsverzeichnis im Hintergrund
  vervollständigt und gecacht wird.
* `Strg+G` filtert das Inhaltsverzeichnis nach Nummer oder Überschrift. `Strg+F` durchsucht
  die Texte des offenen Gesetzes in kleinen Gruppen und zeigt die Treffer fortlaufend an.
* Darstellung umschaltbar:
  * **Kodex-Style**: schmale Spalten (~42 Zeichen), mehrspaltig, seitenweises Blättern.
  * **RIS-Style**: eine Spalte, breiter, zeilenweises Scrollen.

## Entscheidungen

Text aus dem RIS; parallel wird die KI-Zusammenfassung von shrinkwrap.legal
(`GET /api/case-law/shrinkwrap/{court}/{docNumber}`) geholt und daneben angezeigt.

## Markierungen (Textmarker)

Cursor im Text, `v` startet Auswahl, `1`–`4` färbt. Gespeichert in SQLite mit
Dokument-ID **und** (Gesetzesnummer, §, markierter Text) – nach einer Novelle (neue
Dokument-ID) wird die Markierung über den Text wiedergefunden.

## Projekte & Griffband

Projekt = Sammlung von Gesetzen (+ Entscheidungen). Links das **Griffband** (Register-Tabs
wie im Kodex, `alt+1…9`), daneben das **Inhaltsverzeichnis** des aktiven Gesetzes.

## Quellen außerhalb des RIS

Alle Quellen laufen über dasselbe Sitzungsmodell (`LawSession`: Inhaltsverzeichnis + Dokumente,
n/p, Prefetch, Markierungen, Griffband); die Quelle steckt im Schlüssel:

| Schlüssel | Quelle | Einträge |
|---|---|---|
| `10001622` | RIS Bundesrecht | §§ / Artikel |
| `findok:EStR 2000` | Findok-Richtlinie | Abschnitte (Rz-Bereiche) |
| `parl:XXVII:I:951` | Regierungsvorlage | Überblick, Gesetzestext, Vorblatt, Erläuterungen, … |
| `eu:32016R0679` | EU-Rechtsakt | Titel/Erwägungsgründe, Art 1…n, Anhänge (konsolidiert) |
| `eu:12016E` | AEUV / EUV / GRC | Artikel (je ein Cellar-Werk, `12016E267`) |

EU: `eurlex.py` übersetzt Eingaben offline in CELEX-Nummern (Kurztitel-Tabelle, `VO 2016/679`,
alte Zählung `95/46/EG`, `C-311/18` → `62018CJ0311`, Schlussanträge `CC`, Beschlüsse `CO`).
Metadaten, ECLI, konsolidierte Fassungen und auslegende Rechtsprechung kommen per SPARQL;
der Text per Content Negotiation von `publications.europa.eu/resource/celex/…`
(`Accept-Language: deu`). EUR-Lex selbst ist nur Rückfall – dessen Bot-Schutz blockiert Skripte
teilweise. Das HTML (Amtsblatt `oj-*`, konsolidiert `title-article-norm`/Grid-Listen,
Urteile `coj-*`, COM `Titrearticle`) wird in Blöcke und Artikel zerlegt und gecacht.
Artikel-IDs (`eu:32016R0679#art6`) sind versionsunabhängig, Markierungen bleiben also über
neue Fassungen hinweg erhalten (sonst Wiederfinden über den Text).

## Darstellung

`ris_tui/theme.py`: Themes `ris-dark`/`ris-light`; alle Farben (Markierungen, Badges,
Register, Rz) sind Theme-Variablen. Kontraste werden in `tests/test_theme.py` geprüft.

## Speicherort

`~/.local/share/ris-navigator/ris.db` (überschreibbar mit `RIS_NAVIGATOR_DB`).
