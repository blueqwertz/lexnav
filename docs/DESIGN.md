# ris-navigator – Design

Schneller Laptop-Zugang zum österreichischen RIS (OGD-API v2.6): Gesetze, Entscheidungen,
BGBl, Regierungsvorlagen. Die Terminal- und Web-App verwenden den Python-Kern. Die
Electron-App bündelt den TypeScript-Kern.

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
  history.py            # Änderungs-BGBl je §, Fassungen, Diff, Stichtag, Judikatur zum §, Watchlist
  bridge.py             # JSON-RPC über stdin/stdout für die Frontends (python -m ris_core.bridge)
packages/core/         # TypeScript-Kern und gemeinsame Protokolltypen
apps/desktop/           # Desktop-App: Electron (main, Worker, IPC, Menü) + React/shadcn (renderer)
apps/tui/               # Terminal-App in Go (Bubble Tea v2, Lip Gloss v2), Binary ris
  cmd/ris               # Start: Repo finden, Bridge starten, Programm laufen lassen
  internal/rpc          # Bridge-Client (Prozess, Requests, Events, Cancel) + Datentypen
  internal/ui           # Root-Model, Reader, Panels, Overlays, Theme, Abläufe
```

## Frontend ↔ Bridge ↔ ris_core

```
 ris (Go, Bubble Tea)  ──stdin──▶  python -m ris_core.bridge  ──▶  Navigator / Store / history
   tea.Cmd je Aufruf   ◀─stdout──   ein asyncio-Task je Request      (RIS, Findok, Parlament, Cellar)
```

* **Ein Kern, keine Logik in Go.** Netz, Parsing, Quick-Search-Regeln, Jev, Store, Historie und
  auch die Orchestrierung der alten Textual-App (Lesefenster ±§§, Fehler-Platzhalter mit
  einmaligem Toast, Wiederfinden von Markierungen nach Novellen, Gesetzeswahl merken erst nach
  Erfolg) liegen in Python. Go rendert und verwaltet nur UI-Zustand.
* **Protokoll** (Version 1, `bridge.py`): eine JSON-Zeile je Nachricht.
  Request `{"id","op","data"}` → genau eine Antwort `{"id","result"}` oder
  `{"id","error","error_type"}`; dazwischen beliebig viele `{"id","event"}` (Fortschritt,
  Streaming: Strg+F-Treffer, Überschriften, Judikatur je Gericht, Watchlist-Prüfung);
  `{"cancel": id}` beendet einen Request ohne Antwort (Esc in der Suche). Jeder Request ist ein
  eigener Task, langsame Netzaufrufe blockieren nichts. stdout gehört nur dem Protokoll
  (Bibliotheks-Ausgaben werden auf stderr umgeleitet, Go zeigt die letzte stderr-Zeile, wenn die
  Bridge stirbt).
* **Einheiten:** Textoffsets (Markierungen, Suchtreffer, Diff-Marken) zählen je Block-Text in der
  Einheit aus `hello {"units"}`: `utf16` (Standard) oder `codepoint`
  (= Go-Runen = Python-`str`-Index; die Go-App nutzt das). Alle anderen Felder sind normales JSON.
* **Go-Seite:** ein Root-Model (`*ui.App`) mit Layout (Kopfzeile · Griffband · TOC · Reader ·
  Zusammenfassung · Fußzeile; Split-Ansicht: zwei Reader mit Titelzeile), Overlay-Stack (Esc schließt immer, Tasten gehen nie an den Reader
  durch) und Toasts; Overlays/Toasts werden mit dem Lip-Gloss-Compositor über den Hauptschirm
  gelegt. Jeder Bridge-Aufruf ist ein `tea.Cmd`, Ergebnisse kommen als Nachricht zurück.
  Der **Cursor** bestimmt den aktuellen § (TOC-Zeile, Kopfzeile, gemerkte Leseposition);
  Scrollen zieht den Cursor in den sichtbaren Bereich nach.

### Desktop-App (`apps/desktop`)

```
 renderer (React)  ──invoke/send──▶  preload (contextBridge)  ──IPC──▶  main ──Worker-Nachrichten──▶ TypeScript-Kern
   Rpc: rid, Events, Abort/Timeout   ◀── bridge:event {rid, event} ──   CoreClient
```

* **Main** (`src/main`): `CoreClient` leitet IPC-Anfragen, Ereignisse und Abbrüche an
  den Worker weiter. Ein beendeter Worker weist ausstehende Anfragen zurück. Das native Menü
  kommt aus der Keymap; externe Links öffnen im Browser.
* **Worker:** `packages/core` verarbeitet das gemeinsame Protokoll, greift auf die Quellen zu
  und liest und schreibt die bisherige `ris.db` über `node:sqlite`.
* **Renderer** (`src/renderer/src`): ein zustand-Store mit 1–2 `Pane`s (wie `pane` in der TUI:
  Sitzung/Einzeldokument, geladene Teile, Cursor, Fassungsansicht, Strg+F, Ladezähler). Jede
  Aktion bekommt die Pane-ID; Antworten gehen an diese Pane (`updatePane` ist ein No-op für eine
  geschlossene Seite). Die Abläufe sind Ports von `flows.go`/`features.go`/`find.go`
  (`features/*.ts`), die Strg+F-Buchhaltung ist reine Logik (`lib/find.ts`).
* **Reader:** virtualisierte Liste über *alle* Bestimmungen der Sitzung, Zeile = Block bzw.
  Platzhalter je ungeladenem Teil; sichtbare Platzhalter laden per `session_docs` (≤ 8 je Aufruf,
  keine Doppelanfragen); ändern sich Zeilen oberhalb, hält ein Scroll-Anker die Ansicht. Der
  Cursor ist ein Absatz und folgt dem Scrollen; sein § ist der aktuelle (TOC, Titel, `pos:*`).
  Jeder Block rendert genau seinen Text (Spans für fett/Marker/Diff/Treffer), DOM-Auswahl-Offsets
  sind daher Block-Offsets in UTF-16 (`hello {"units": "utf16"}`). Side-by-side = Zeilenpaare
  (zwei Spalten in einer Zeile → Absätze immer gleich hoch).
* **Keymap** (`src/shared/keymap.ts`): einzige Quelle für Tasten (TUI + ⌘), Hilfe, Palette,
  Menü-Accelerators. Auf dem Mac registriert das Menü nur ⌘-Kombinationen (Einzeltasten könnten
  sonst beim Tippen auslösen); die Tasten verarbeitet der Renderer, ein Menüklick direkt nach
  derselben Taste wird ignoriert.
* Bridge-Ergänzung für die GUI: `item_copy` (Register in ein anderes Projekt kopieren/verschieben).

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
* Darstellung: eine Spalte (RIS-Style, höchstens 96 Zeichen), zeilenweises Scrollen; `Bild↓`
  blättert einen Bildschirm. Die mehrspaltige Kodex-Ansicht wurde entfernt (Setting `mode`
  wird ignoriert).
* **Split-Ansicht** (`t`): zwei Reader nebeneinander, getrennt bedienbar (siehe unten).

### Split-Ansicht

Aller Dokument-Zustand eines Readers steckt in einem `pane` (Reader, Sitzung/Einzeldokument,
TOC/Gliederung, Fassungsansicht, Strg+F-Suche, Ladezähler, Zusammenfassung, Status). `App`
bettet die **fokussierte** `pane` ein (`*pane`), `App.panes` hält eine oder zwei. Deshalb
arbeitet jede Funktion (Suche, `r`, `f`, Vergleich, Markieren …) unverändert auf „dem“ Reader –
sie sieht immer die aktive Seite. Jeder Bridge-Aufruf merkt sich die `pane`, aus der er kam
(`resultMsg.pane`, auch Stream-Events); `App.inPane` führt die Antwort mit dieser Seite im
Vordergrund aus und stellt den Fokus danach wieder her. So landet ein langsames Ergebnis nie in
der anderen Seite; eine Antwort für eine geschlossene Seite läuft ins Leere. Öffnet eine Antwort
ein Overlay (Trefferliste, Verweise), behält diese Seite den Fokus.

Beim Öffnen wird die aktive Seite geklont (eigene Parts/Cursor, geteilte Dokumente – Markierungen
erscheinen auf beiden Seiten); `setMarks`/`dropMark` und das nachgeladene Inhaltsverzeichnis
gelten für alle Seiten mit demselben Dokument bzw. Gesetz. Im Split entfallen Griffband und
Zusammenfassung (`geom`), jede Seite hat eine eigene Titelzeile. Das TOC gibt es je Seite
(`splitTOCW`: 30 oder 24 Spalten, nur wenn der Text daneben ≥ `splitTextMin` = 60 Spalten
behält, sonst 0); es rendert den TOC-Zustand der jeweiligen `pane` und folgt deren Cursor.
Tastaturfokus aufs TOC gibt es im Split nicht (Tab wechselt die Seiten), Maus ja. Der Fassungsvergleich prüft die
Breite seiner Seite (`cmpWidth`, < 100 → Markup). Esc schließt den Split wie `t`, aber nur als
letzte Stufe in `readerKey`: Overlays (inkl. Strg+F-Leiste) bekommen Esc zuerst, dann Auswahl/
Treffer-Markierung, dann Fassung/Vergleich → § (`backToLaw`). Overlays und die Strg+F-Leiste
bleiben im Split bewusst über der ganzen Breite. Gespeichert wird `split` als JSON
`{"focus":0|1,"panes":[{"law":…,"doc_id":…}|{"hit":…}|{}]}`, beim Öffnen/Schließen und beim
Beenden; `hello` liefert es zurück.

## Entscheidungen

Der Entscheidungstext kommt aus dem RIS. Die Zusammenfassung zur geöffneten Entscheidung
wird einzeln über
`GET /api/case-law/shrinkwrap/{court}/{docNumber}` ab. Der Desktop-Kern ruft die API lokal
auf, die Web-App über ihren Server. Die Anzeige verlinkt [shrinkwrap.legal](https://shrinkwrap.legal/)
und kennzeichnet den Inhalt als KI-generiert. In breiten Fenstern lädt die rechte Leiste
die Zusammenfassung beim Öffnen. In schmalen Fenstern startet der Abruf beim Öffnen des
Dialogs. Erfolgreiche Antworten werden sieben Tage zwischengespeichert. Mit
`RIS_NAVIGATOR_SHRINKWRAP=0` lässt sich die Integration abschalten.

„Stand“ am unteren Rand des Lesebereichs zeigt den Abrufzeitpunkt des geöffneten Dokuments
oder Abschnitts aus dem Dokumentcache an. Ein Klick ruft den Text erneut von der Quelle ab
und aktualisiert den Dokumentcache. Der bisherige Text bleibt bei einem Abruffehler sichtbar.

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

## Suche im Dokument (Strg+F)

Eine Blocksuche für alle Dokumenttypen (`bridge.block_hits`): Bezeichnungen, die die Eingabe
nennt (`§ 2`/`Artikel I` am Zeilenanfang, `Rz 102`-Blöcke, Randnummern `45  …`), Überschriften
(h1–h3, §-Titel) und Text (leerraumtolerant). Sitzungen (Gesetz, Findok, RV, EU-Rechtsakt)
suchen über `session_search` alle Teile ab der Leseposition und liefern zuerst die
TOC-Treffer (Bezeichnungen, Überschriften, Gliederungseinträge); Einzeldokumente über
`doc_search`. Jeder Treffer hat `kind` und `kind_label` (Typspalte). Die Go-Leiste springt zum
ersten Treffer hinter dem Cursor, sobald kein näherer mehr eintreffen kann.

## Änderungen, Fassungen, Watchlist (`history.py`)

* **Letzte Änderung je §:** `Kundmachungsorgan` des §-Dokuments (`JGS Nr. 946/1811 zuletzt
  geändert durch BGBl. I Nr. 110/2025`) + `Inkrafttretensdatum` → „geändert durch … (in Kraft …)“,
  Zitat „§ 879 ABGB idF BGBl 1992/275“. BGBl vor 2004 öffnen direkt aus dem PDF-Archiv
  (`BgblPdf`, ID `1992_275_0`; `BgblAlt` filtert die Nummer nicht). Vom BGBl führt `r` zur RV
  (Metadaten `Regierungsvorlage` + `Gesetzgebungsperiode`).
* **Historie:** BrKons-Suche nach Gesetzesnummer + § **ohne** `Fassung.FassungVom` liefert alle
  Fassungen (je eigenes Kundmachungsorgan, In-/Außerkrafttreten). Geltend = heute in Kraft;
  künftige und „nie in Kraft“ (gleichtägig ersetzt) werden markiert. Gecacht 24 h (`hist:`).
* **Diff:** `difflib` über Wort-Token beider Fassungen mit Block-Trennern → Blöcke mit
  `=`/`-`/`+`-Segmenten; Go zeigt sie im Reader (rot/durchgestrichen, grün/unterstrichen).
* **Fassungsvergleich side-by-side:** `align_blocks` richtet die Absätze aus – `SequenceMatcher`
  über die (whitespace-normierten) Blocktexte paart unveränderte Absätze exakt; in den geänderten
  Bereichen paart eine reihenfolgetreue DP die Absätze mit maximaler Wort-Ähnlichkeit (≥ 0,3),
  der Rest wird „entfernt“/„neu“. Je Paar ein eigener Wort-Diff → Marken je Seite.
  `norm_diff {side: true}` liefert zusätzlich `side = {doc, left, marks}`: zwei gleich lange
  Blocklisten (Stil `gap` für leere Zellen), das rechte Dokument wird gemerkt, `doc_search`
  sucht darin **und** in der linken Seite (`side: old|new`). Go: `Reader.Side` legt beide Seiten
  zeilengleich aus (die kürzere Seite bekommt Leerzeilen), Cursor/Auswahl rechts. Bridge 0.3.0;
  ältere Bridges ohne `side` → nur Markup.
* **Stichtag:** TOC mit `Fassung.FassungVom` – wird nicht als TOC des Gesetzes gespeichert.
* **Judikatur zum §:** RIS-Judikatur `Norm=ABGB §879` für Justiz, VwGH, VfGH, BVwG parallel,
  gestreamt, neueste zuerst, gecacht 24 h.
* **Watchlist:** Tabelle `watch`; § = Dokumentnummer der geltenden Fassung (neue Fassung → neue
  Nummer), Gesetz = Menge der Dokumentnummern. Prüfung beim Start im Hintergrund (≤ alle 6 h),
  „gesehen“ übernimmt den neuen Stand; aus der Übersicht führt Enter zum Diff alt → neu.

## Darstellung

`apps/tui/internal/ui/theme.go`: Themes `ris-dark`/`ris-light` (Paletten wie zuvor in Textual)
plus Diff-Farben; alle Farben (Markierungen, Badges, Register, Rz, Diff) kommen aus dem Theme.
Kontraste prüft `TestThemeToggleAndContrast`. Modus: `RIS_NAVIGATOR_THEME` > gespeichert >
`COLORFGBG` > Terminal-Hintergrund (OSC 11 über Bubble Tea) > dunkel.

## Speicherort

`~/.local/share/ris-navigator/ris.db` (überschreibbar mit `RIS_NAVIGATOR_DB`).
