# LexNav

[![LexNav CI](https://github.com/blueqwertz/ris-navigator/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/blueqwertz/ris-navigator/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)

Schneller Zugang zum österreichischen Rechtsinformationssystem (RIS, OGD-Schnittstelle v2.6)
am Laptop: Gesetze, Entscheidungen, BGBl, Regierungsvorlagen, Findok, EU-Recht.
Verfügbar als Terminal-App (TUI) und als Desktop-App (Electron).
Design: [docs/DESIGN.md](docs/DESIGN.md).

## Terminal-App (`ris`, Go + Bubble Tea)

Voraussetzungen: [uv](https://docs.astral.sh/uv/) (für den Python-Kern) und Go ≥ 1.26 (ältere
Go-Versionen laden die passende Toolchain automatisch, `GOTOOLCHAIN=auto`).

```bash
uv sync                         # Kern + Bridge (oder: uv sync --extra jev   für den Jev-Fallback)
cd apps/tui && go build -o ris ./cmd/ris && cd -
apps/tui/ris                    # findet das Repo selbst (liegt darin)
# global: (cd apps/tui && go install ./cmd/ris)  und  export RIS_NAVIGATOR_REPO=~/projects/ris-navigator
```

`ris` startet den Kern als Kindprozess (`uv run --project <repo> python -m ris_core.bridge`) und
spricht mit ihm zeilenweise JSON-RPC (siehe [docs/DESIGN.md](docs/DESIGN.md)). Das Repo wird
neben dem Binary bzw. im Arbeitsverzeichnis gesucht; sonst `ris --repo ~/projects/ris-navigator`
oder `RIS_NAVIGATOR_REPO=…`. Eigener Bridge-Befehl (z. B. venv ohne uv):
`ris --bridge "/pfad/.venv/bin/python -m ris_core.bridge"` bzw. `RIS_BRIDGE=…`.

Daten (Cache, Markierungen, Projekte, Watchlist): `~/.local/share/ris-navigator/ris.db`
(anders: `RIS_NAVIGATOR_DB=/pfad/ris.db`).

Tests: `uv run pytest -q` (Kern, Bridge) · `cd apps/tui && go test ./... && go vet ./...`.

## Desktop-App (`apps/desktop`, Electron + React + shadcn/ui)

Gleicher Funktionsumfang wie die TUI (Abgleich: [docs/DESKTOP-PARITY.md](docs/DESKTOP-PARITY.md)),
gleiche Bridge, gleiche Daten (`ris.db`, Theme, Split, Vergleichsansicht – beide Apps sehen denselben
Stand). Voraussetzungen: [uv](https://docs.astral.sh/uv/) (Kern), Node ≥ 20 und pnpm.

```bash
uv sync                                   # Kern + Bridge (einmal, im Repo)
cd apps/desktop && pnpm i && pnpm dev     # Entwicklung (Hot Reload)
pnpm build && pnpm start                  # gebaute App starten
pnpm package                              # entpackte App in dist/ (mac: dist/mac*/LexNav.app)
pnpm dist                                 # Installer: dmg/zip (mac), AppImage (Linux), nsis (Windows); unsigniert
```

`pnpm i` prüft danach per `postinstall` (`scripts/ensure-electron.mjs`), ob das Electron-Binary
wirklich entpackt wurde. Electrons eigenes Install-Skript bricht unter neueren Node-Versionen
(z. B. Node 26) still ab, `pnpm dev` meldet dann „Electron uninstall“. Das Skript entpackt die
ZIP in diesem Fall aus dem Electron-Cache selbst (Prüfsumme wie beim Original).

Der Main-Prozess startet die Bridge wie die TUI (`uv run --project <repo> python -m ris_core.bridge`)
und reicht Requests, Streaming-Events und Abbrüche per IPC an die Oberfläche durch
(`contextIsolation`, Sandbox, kein `nodeIntegration`). Repo: `--repo DIR` > `RIS_NAVIGATOR_REPO` >
gesucht ab dem App-Verzeichnis bzw. Arbeitsverzeichnis > zuletzt im Dialog gewählt (Einstellungen →
„Repo wählen …“, nötig, wenn die gepackte App außerhalb des Repos liegt). Eigener Bridge-Befehl:
`--bridge "…"` bzw. `RIS_BRIDGE=…`. Eine aus dem Finder gestartete App findet `uv` auch unter
`~/.local/bin` und `/opt/homebrew/bin`.

Bedienung: alle TUI-Tasten (siehe unten), wo sie in einer GUI Sinn ergeben – Einzeltasten nur,
wenn kein Eingabefeld den Fokus hat –, auf dem Mac zusätzlich ⌘: `⌘K` Suche, `⌘F` im Dokument
suchen (`⌘G`/`⇧⌘G` weiter/zurück), `⌘L` zu § springen, `⌘P` Projekte, `⌘1…9` Register,
`⌘W` Register bzw. Split-Seite schließen (nie das Fenster), `⌘,` Einstellungen, `⇧⌘P`/`F2` Befehle,
`⌘B` Inhaltsverzeichnis, `⇧⌘B` Seitenleiste, `⌥⌘B` rechte Leiste, `⇧⌘D` Split. `?` zeigt alle Tasten
(aus derselben Keymap wie Menü und Palette). Alles geht auch per Maus: Rechtsklick im Text
(markieren, Verweise, Fassungen, Judikatur, beobachten, Browser, in Split öffnen …), im
Inhaltsverzeichnis und im Griffband, Menüleiste, Buttons mit Tooltips.

Der Reader zeigt das **ganze Gesetz als einen Textstrom**: jede Bestimmung steht an ihrem Platz,
noch nicht geladene erscheinen als Platzhalter und laden beim Hineinscrollen (vor- und rückwärts);
das Inhaltsverzeichnis folgt dem Cursor-Absatz. Gleiches gilt für Findok-Richtlinien,
Regierungsvorlagen und EU-Rechtsakte.

Tests: `pnpm typecheck && pnpm lint && pnpm test` (vitest: Keymap, Bridge-Client gegen eine
Fake-Bridge, RPC, Text-Rendering, Strg+F-Logik, Abläufe/Split mit Fake-Bridge) ·
`RIS_SMOKE=1 pnpm smoke` (Client gegen die echte Bridge, Netz nötig) ·
`test/smoke-electron.sh <dir>` (ganze App headless, offscreen, mit Screenshots; nur zur Kontrolle
auf Rechnern ohne Bildschirm – `RIS_NAVIGATOR_DB` auf eine Kopie setzen).

## Quick Search (`/` oder `Strg+K`)

| Eingabe | öffnet |
|---|---|
| `533 abgb`, `§ 1295 ff ABGB`, `abgb 533`, `art 7 b-vg` | die Bestimmung, mitten im Gesetz – Nachbar-§§ werden im Hintergrund geladen |
| `abgb` | das Gesetz mit Inhaltsverzeichnis (bzw. dort, wo du zuletzt warst, via Griffband) |
| `4 Ob 8/25t`, `Ra 2020/01/0001`, `G 123/2020`, `W123 2234567-1`, `ECLI:AT:…` | die Entscheidung |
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

## Tasten

`?` zeigt alle Tasten, `F2` alle Befehle.

| Taste | |
|---|---|
| `/` `Strg+K` | Quick Search (Live-Deutung mit Typ-Badge, ↑↓ Verlauf, Esc bricht ab) |
| `Leertaste` `Bild↓` / `Bild↑` (`Shift+Leertaste`) | Seite vor / zurück |
| `n` / `p` | nächster / voriger § (Artikel, Abschnitt, RV-Dokument); während einer Strg+F-Suche: Treffer |
| `j k h l` Pfeile · `w` `b` · `g` `G` | Cursor · Wort · Anfang/Ende |
| `t` · `Tab` | **Split-Ansicht** ein/aus (zwei Dokumente nebeneinander) · andere Seite (auch Mausklick) |
| `Strg+G` | zu einer Bestimmung springen (`1295`, `§ 5a`, `Art. 7`, Wort aus der Überschrift) |
| `Strg+F` | Suchleiste fürs **ganze Dokument** – Gesetz, Entscheidung, Rechtssatz, BGBl, RV (alle Teile), Findok, EU-Rechtsakt, EuGH-Urteil: Bezeichnungen (`879a`, `Art. 7`, `Rz 102`, `Rn 45`), Überschriften, Text, auch noch nicht geladene Teile. Enter springt zum nächsten Treffer hinter dem Cursor, dann `n`/↓/Enter bzw. `p`/↑/Shift+Enter (Zähler 3/17); Esc beendet, `n`/`p` sind wieder normal |
| `Strg+B` · `Tab` | Inhaltsverzeichnis ein/aus · Fokus Griffband → Inhalt → Text (im Split: andere Seite) |
| `v`, dann `1`–`4` · `x` · `c` · `m` | markieren (ohne Auswahl: Absatz) · entfernen · kopieren (in einer Fassung: `v` … `c`) · Übersicht |
| `Strg+P` · `+` · `Alt+1…9` | Projekte · ins Griffband · Register öffnen (Griffband: Entf entfernt) |
| `r` | Verweise: § → **geändert durch BGBl …** (→ BGBl → RV) + Fassungen + Judikatur · RV → Gesetze/BGBl · EU → Fassungen + EuGH |
| `f` | Fassungen des §: öffnen, `c` Vergleich mit der geltenden, `d` Diff zur vorigen; im Text `<` `>` blättern, Esc zurück |
| `c` · `s` | in einer Fassung: **Fassungsvergleich** mit der geltenden (nochmal `c`: zurück; geltende Fassung: nur Hinweis) · im Vergleich/Diff: **side-by-side ↔ Markup** (gemerkt) |
| `D` | ganzes Gesetz zum Stichtag (TT.MM.JJJJ), am selben §; Kopfzeile „Fassung vom …“ |
| `J` | Judikatur zum § (OGH, VwGH, VfGH, BVwG), neueste zuerst |
| `W` · `Strg+W` | § beobachten (F2: ganzes Gesetz) · Watchlist „geändert seit letztem Besuch“ → Diff |
| `y` | Zitat kopieren, z. B. `§ 879 ABGB idF BGBl 1992/275` (OSC 52, auch über SSH) |
| `o` | im Browser öffnen (über SSH: Link kopieren) |
| `Strg+T` · `q` | hell/dunkel · Ende |

Das Inhaltsverzeichnis folgt dem **Cursor**: der § unter dem Cursor ist markiert, steht in der
Kopfzeile und bleibt im Inhaltsverzeichnis mittig sichtbar – beim Blättern, Scrollen, `n`/`p` und
nach Sprüngen. Lange Titel werden mit „…“ gekürzt, die volle Überschrift steht oben.

Markierungen und Griffband funktionieren für RIS, Findok, Regierungsvorlagen und EU-Recht.

Der Reader zeigt eine Spalte (RIS-Ansicht, höchstens 96 Zeichen breit) und scrollt zeilenweise;
die frühere mehrspaltige Kodex-Ansicht gibt es nicht mehr (ein gespeichertes `mode=kodex` wird
ignoriert).

### Split-Ansicht (`t`)

`t` teilt den Reader in zwei Hälften. Beide zeigen zuerst dasselbe Dokument an derselben Stelle,
danach sind sie **völlig unabhängig**: eigenes Dokument, Cursor, Scrollen, Strg+F-Suche, `/`
(öffnet in der aktiven Seite), Verweise `r`, `n`/`p`, Markieren, Fassungen/Vergleich, Auswahl
und Kopieren, Esc zurück zum §. `Tab` (oder ein Mausklick in die Seite) wechselt die aktive
Seite; sie hat die hervorgehobene Titelzeile (`▶`), die Kopfzeile zeigt „Split · links/rechts“
und ihr Dokument. Overlays (Suche, Verweise, F2, Hilfe) gehören zur aktiven Seite; eine Antwort
der Bridge landet immer auf der Seite, die gefragt hat, auch wenn der Fokus inzwischen
gewechselt hat. Das Mausrad scrollt die Seite unter dem Zeiger.

Im Split gibt es kein Griffband – beide Spalten brauchen den Platz.
**Jede Seite hat ihr eigenes Inhaltsverzeichnis** links neben ihrem Text, das dem Cursor dieser
Seite folgt (Klick springt in dieser Seite), sofern der Text daneben noch mindestens 60 Spalten
hat (ab etwa 175 Spalten Terminalbreite); sonst wird es automatisch ausgeblendet und beim
Breiterziehen wieder eingeblendet. `Strg+B` blendet es aus/ein. Ein Fassungsvergleich side-by-side ist in einer Hälfte zu schmal
und erscheint als Markup (erst ab 201 Spalten bleibt side-by-side). `t` schließt den Split: die
aktive Seite bleibt, alles andere ist wie vorher. **Esc** schließt ihn ebenso – aber nur, wenn
Esc sonst nichts zu tun hat: ein offenes Overlay, die Strg+F-Leiste, eine Auswahl oder
Treffer-Markierung und eine Fassung/ein Vergleich (Esc → zurück zum §) gehen vor. Ab 60 Spalten verfügbar. Offener Split und die
Dokumente beider Seiten werden gemerkt (Setting `split`) und beim nächsten Start
wiederhergestellt (Fassungen/Vergleiche als der § im Gesetz).

### Änderungen, Fassungen, Watchlist

Jede Bestimmung kennt ihre letzte Änderung („geändert durch BGBl. I Nr. 110/2025 (in Kraft
01.01.2026)“, aus dem Kundmachungsorgan des RIS-Dokuments). Die Historie kommt aus der
OGD-Suche ohne Fassungsfilter (alle Fassungen mit gültig von–bis und Änderungs-BGBl, gecacht).
Der Diff vergleicht wortweise: gestrichen = rot und durchgestrichen, neu = grün und unterstrichen.

**Fassungsvergleich:** In einer älteren Fassung (über `r` → Fassungen oder `f`) zeigt `c` den
Vergleich mit der geltenden Fassung, `s` wechselt zwischen zwei Ansichten:

* **side-by-side** – links die angeschaute (ältere), rechts die geltende Fassung; Absätze stehen
  nebeneinander (unveränderte genau, geänderte nach Ähnlichkeit gepaart, neue/aufgehobene mit
  leerer Gegenseite), entfernt rot/durchgestrichen links, neu grün/unterstrichen rechts.
  Cursor, Auswahl und Kopieren arbeiten auf der rechten Seite; **Strg+F sucht in beiden
  Fassungen** (Trefferliste „links ·“/„rechts ·“, der Cursor steht auf der Zeile des Treffers).
  Das Inhaltsverzeichnis weicht den zwei Spalten (ab 160 Spalten wieder da). Unter 100 Spalten (auch in einer Hälfte der Split-Ansicht) automatisch Markup mit
  Hinweis.
* **Markup** – ein Text wie beim Diff.

Die Wahl wird gemerkt (Setting `compare_layout`). `<` `>` blättern im Vergleich durch die
Fassungen (bei der geltenden: Fassung allein + Hinweis); Kopfzeile z. B. „Fassung 01.03.1991 ↔
geltend · +283 −23 · side-by-side“. Dieselbe Umschaltung gilt für `d` (Diff zur vorigen) und den
Watchlist-Diff. Markieren (`1`–`4`) geht nur in der Fassung selbst.
Beobachtete §§ und Gesetze werden beim Start im Hintergrund geprüft (höchstens alle 6 h);
Änderungen erscheinen als „● n geändert“ in der Kopfzeile.

## Darstellung

Helles und dunkles Theme. Standard: automatisch nach Terminal-Hintergrund (`COLORFGBG`, sonst
OSC-11-Abfrage, sonst dunkel). `Strg+T` oder `F2` → „Darstellung …“ wechselt und merkt sich die
Wahl; `RIS_NAVIGATOR_THEME=dark|light|auto` überschreibt beides.

Die Gesetzessuche prüft die Bestimmungen des offenen Gesetzes ab der aktuellen Leseposition und
zeigt Treffer während des Ladens. Bei einem großen Gesetz kann der erste Durchlauf länger dauern,
weil noch ungecachte Bestimmungen vom RIS geladen werden.

Markierungen hängen an Dokument **und** Text: nach einer Novelle (neue Dokumentnummer)
werden sie im neuen Text wiedergefunden.

## Struktur

```
packages/ris_core   RIS-Client, Quick-Search-Regeln, XML-Parser, SQLite-Store, KI,
                    Historie/Watchlist, JSON-RPC-Bridge (python -m ris_core.bridge)
apps/tui           Terminal-App in Go (Bubble Tea), Binary ris
apps/desktop       Desktop-App (Electron + React + shadcn/ui), pnpm
tests/              pytest (offline; Netz-Smoke-Tests: uv run pytest -m network)
```
