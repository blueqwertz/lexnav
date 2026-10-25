# ris-navigator – Design

Schneller Laptop-Zugang zum österreichischen RIS (OGD-API v2.6): Gesetze, Entscheidungen,
BGBl, Regierungsvorlagen. Zuerst eine Terminal-App (TUI), danach eine grafische Oberfläche.
Beide Apps teilen sich einen Kern.

## Repo-Layout (uv-Workspace)

```
packages/ris_core/      # gemeinsame Logik, keine UI
  api.py                # RIS-OGD-Client (httpx, async)
  xmlparse.py           # RIS-XML -> Blöcke (Überschrift, Absatz, Ziffer, …)
  query.py              # Quick-Search: Freitext -> präzise Anfrage(n) (regelbasiert)
  llm.py                # optionaler KI-Fallback für Freitext, den die Regeln nicht verstehen
  shrinkwrap.py         # KI-Zusammenfassungen von api.shrinkwrap.legal
  store.py              # SQLite: Cache, Gesetzes-Index, Markierungen, Projekte
  service.py            # Fassade: resolve(), open_law(), prefetch, …
apps/tui/               # Textual-App  (ris-tui)
apps/gui/               # später: grafische Oberfläche auf demselben Kern
```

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
| alles andere | KI-Fallback | LLM liefert strukturierte Absicht (JSON) -> wieder präzise Anfrage; ohne KI: Volltextsuche |

Die Regeln sind deterministisch und offline; die KI ist nur Fallback und gibt nie direkt
Treffer aus, sondern nur Suchparameter, die dann gegen das RIS laufen.

Grenze: OGD-Metadaten der Regierungsvorlagen haben keine GP/Beilagen-Nummer –
`RV 1234 BlgNR XXVII. GP` kann daher nur über Titel/Volltext gefunden werden.

## Gesetze lesen

* Öffnen von § 533 lädt sofort § 533 und die Nachbarn (Bereichsabfrage) und baut im
  Hintergrund das ganze Inhaltsverzeichnis (alle §§ des Gesetzes, seitenweise, gecacht).
* Ein Hintergrund-Worker holt fortlaufend die umliegenden Paragraphen (±N) – Weiterblättern
  ohne Wartezeit. Der Reader zeigt einen durchgehenden Textstrom.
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

## Speicherort

`~/.local/share/ris-navigator/ris.db` (überschreibbar mit `RIS_NAVIGATOR_DB`).
