# ris-navigator

Schneller Zugang zum österreichischen Rechtsinformationssystem (RIS, OGD-Schnittstelle v2.6)
am Laptop: Gesetze, Entscheidungen, BGBl, Regierungsvorlagen, Findok, EU-Recht. Terminal-App (TUI).
Design: [docs/DESIGN.md](docs/DESIGN.md).

## Start

```bash
uv sync                 # oder: uv sync --extra jev   (Jev-Fallback für Freitext)
uv run ris-tui
```

Daten (Cache, Markierungen, Projekte): `~/.local/share/ris-navigator/ris.db`
(anders: `RIS_NAVIGATOR_DB=/pfad/ris.db`).

## Quick Search (`/` oder `Strg+K`)

| Eingabe | öffnet |
|---|---|
| `533 abgb`, `§ 1295 ff ABGB`, `abgb 533`, `art 7 b-vg` | die Bestimmung, mitten im Gesetz – Nachbar-§§ werden im Hintergrund geladen |
| `abgb` | das Gesetz mit Inhaltsverzeichnis (bzw. dort, wo du zuletzt warst, via Griffband) |
| `4 Ob 8/25t`, `Ra 2020/01/0001`, `G 123/2020`, `W123 2234567-1`, `ECLI:AT:…` | die Entscheidung + KI-Zusammenfassung von shrinkwrap.legal |
| `RS0014510` | den Rechtssatz |
| `bgbl i 87/2015`, `BGBl. I Nr. 87/2015` | das Bundesgesetzblatt |
| `rv 958 xxvii`, `958 d.B. 27. GP`, `rv erbrechts-änderungsgesetz` | Regierungsvorlage (Parlament): Überblick, Gesetzestext, Erläuterungen, … · `r` → betroffene Gesetze / BGBl |
| `jud zu 879 abgb` | Judikatur (Rechtssätze + Entscheidungen) zur Norm, neueste zuerst |
| `estr rz 102`, `rz 102 estr`, `lstr`, `EStR 2000 Rz 102` | Findok-Richtlinie mit Inhaltsverzeichnis, Cursor auf der Randzahl |
| `RV/3100783/2020`, `RV/0123-W/09`, `BMF-010203/0252-VI/6/2013`, `2025-0.445.567` | BFG-/UFS-Entscheidung bzw. BMF-Dokumente nach GZ |
| `findok liebhaberei`, `bfg vermietung` | Findok-Volltext (BMF + BFG) |
| `art 6 dsgvo`, `dsgvo art 17`, `art 6 abs 1 lit f dsgvo`, `art 5 ki-vo` | EU-Artikel, neueste konsolidierte Fassung (Kurztitel: DSGVO, DSA, DMA, KI-VO/AI Act, NIS2, MiCA, DORA, Data Act, Rom I, EuGVVO, MwStSystRL, … – 79 Stück) |
| `vo 2016/679`, `rl 2019/1937`, `Richtlinie 95/46/EG`, `VO (EG) Nr. 1907/2006`, `beschluss 2020/1234`, `empfehlung 2003/361`, `durchführungsverordnung (eu) 2019/947` | EU-Rechtsakt (Verordnung, Richtlinie, Beschluss, Empfehlung, delegierte/Durchführungsrechtsakte) |
| `aeuv 267`, `art 47 grc`, `art 4 euv` | Artikel der Verträge / Grundrechtecharta |
| `C-311/18`, `T-604/18`, `sa C-311/18`, `rs 26/62`, `ECLI:EU:C:2020:559` | EuGH-/EuG-Urteil bzw. Schlussanträge |
| `32016R0679`, `02016R0679-20160504`, `COM(2020) 825` | jedes Dokument per CELEX, konsolidierte Fassung, Kommissionsvorschlag |
| `erwg 26 dsgvo` | Erwägungsgrund (aus der Amtsblatt-Fassung) |
| `eu künstliche intelligenz`, `eugh schrems` | EUR-Lex-Titelsuche (Rechtsakte bzw. Rechtsprechung) |
| alles andere (`notwehr`, `kündigungsfrist angestellte`, `und 879?` im offenen ABGB) | Jev (TypeSafe) wählt Dokumentart, Gesetz, §, Gericht (falls `TYPESAFE_API_KEY`), sonst Volltext |

Die Regeln sind deterministisch und offline; das Overlay zeigt schon beim Tippen, wie die
Eingabe verstanden wird (Typ-Badge), und bietet die letzten Suchen an (↑↓).

### Jev als Fallback

Greift keine Regel (oder findet die Regel nichts), fragt die App **Jev** von TypeSafe – ein
Modell, das keine Texte erzeugt, sondern nur aus vorgegebenen Optionen wählt. In *einer*
Anfrage (alle Fragen parallel): Dokumentart, Gesetz (bis 255 offline vorgefilterte Kandidaten
aus einem Katalog mit Themen-Stichworten, plus Gesetze im Griffband/zuletzt gesucht/offen),
Paragraph (nur Zahlen, die wirklich in der Eingabe stehen), Gericht, „Rechtsprechung statt
Normtext?“ und „bezieht sich das auf das offene Dokument?“. Gesetz und Gericht haben je eine
Kontrollfrage („ist überhaupt ein Gesetz gemeint?“), damit eine Wahl nicht erzwungen wird.

Entscheidend ist die Wahrscheinlichkeit der unsichersten Teilentscheidung: ab 0,80 wird direkt
geöffnet, ab 0,45 zeigt die App die besten Vorschläge zur Auswahl (plus Volltext), darunter
normale Volltextsuche. Die Anzeige lautet z. B. „Jev: Norm § 879 ABGB · 0.91“. Antworten werden
im Store gecacht; Timeout 1,5 s, danach Volltext.

```bash
uv sync --extra jev
export TYPESAFE_API_KEY=…            # https://console.typesafe.ai
# RIS_NAVIGATOR_AI=jev (Standard) | claude (alter Claude-Interpreter, --extra ai) | off
# RIS_NAVIGATOR_JEV_MODEL=jev-1.14.0 (festgepinnt, Schwellen darauf abgestimmt)
uv run python scripts/eval_jev.py    # Trefferquote + Latenz auf tests/jev_eval.jsonl
```

EU-Recht kommt vom Amt für Veröffentlichungen: Metadaten/Suche über den offenen
Cellar-SPARQL-Endpoint, Volltext per CELEX (deutsch bevorzugt) aus Cellar, EUR-Lex als
Rückfall. Rechtsakte öffnen in der neuesten konsolidierten Fassung (Hinweis oben im Text),
`r` zeigt alle Fassungen, die Amtsblatt-Fassung und die EuGH-Rechtsprechung zum Rechtsakt.

## Lesen, markieren, Projekte

`?` zeigt alle Tasten. Wichtigste:

- `Leertaste` / `Shift+Leertaste` – Seite vor/zurück · `n`/`p` – nächster/voriger §
- `t` – Kodex-Stil (schmale Spalten, seitenweise) ↔ RIS-Stil · `[` `]` – Spaltenbreite
- `v` + Cursor (oder Maus ziehen), dann `1`–`4` – Textmarker; `x` entfernt; `m` – Übersicht
- `Strg+P` – Projekte · `+` – Gesetz/Entscheidung ins Griffband · `Alt+1…9` – Register
- `r` – Verweise: RV → betroffene Gesetze/BGBl · § → Judikatur · EU-Rechtsakt → Fassungen + EuGH
- `Strg+T` – hell/dunkel · `F2` – Befehle (Command Palette)

Markierungen und Griffband funktionieren für RIS, Findok, Regierungsvorlagen und EU-Recht.

## Darstellung

Helles und dunkles Theme. Standard: automatisch nach Terminal-Hintergrund (`COLORFGBG`, sonst
OSC-11-Abfrage, sonst dunkel). `Strg+T` oder `F2` → „Darstellung …“ wechselt und merkt sich die
Wahl; `RIS_NAVIGATOR_THEME=dark|light|auto` überschreibt beides.

Markierungen hängen an Dokument **und** Text: nach einer Novelle (neue Dokumentnummer)
werden sie im neuen Text wiedergefunden.

## Struktur

```
packages/ris_core   RIS-Client, Quick-Search-Regeln, XML-Parser, SQLite-Store, shrinkwrap, KI
apps/tui            Textual-App (ris-tui)
tests/              pytest (offline; Netz-Smoke-Tests: uv run pytest -m network)
```
