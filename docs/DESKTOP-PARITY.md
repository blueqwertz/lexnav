# Desktop-Parität: TUI → Electron-App

Abnahmekriterium für die Desktop-App (`apps/desktop`, Electron + React + shadcn/ui), gleiche
Gliederung wie [TUI-PARITY.md](TUI-PARITY.md). Referenz bleibt die Go-TUI (`apps/tui`); beide
sprechen dieselbe Bridge (`python -m ris_core.bridge`) und teilen `ris.db` und die Settings
(`theme`, `split`, `compare_layout`, `ris_width`, `start_search`, `pos:*`).

Legende: `[x]` umgesetzt und auf der vps geprüft – vitest (Fake-Bridge wie `fake_test.go`,
`test/flows.test.ts`), Smoke gegen die echte Bridge (`pnpm smoke`) bzw. headless Electron-Lauf
mit echter Bridge, gescripteten Schritten und Screenshots (`test/smoke-electron.sh`) ·
`[~]` umgesetzt, aber nur am Mac mit echter GUI prüfbar (Maus, Tastatur-Feeling, Optik, Menü,
Zwischenablage, Browser) · `[ ]` offen · `[–]` bewusst anders/entfallen (Begründung dabei).

**Wichtig:** Kein Punkt ist an einer echten GUI getestet (vps headless). `[x]` heißt: Logik per
Test und Darstellung per Offscreen-Screenshot geprüft – das Bedienen selbst (Klicks, Tasten im
echten Fenster) steht in der Mac-Checkliste der Handoff-Note.

## Start / Rahmen

- [x] Start öffnet Quick Search sofort (Setting `start_search`, Standard an; abschaltbar in Einstellungen)
- [x] Kopfzeile = schlanke Titelleiste: Suchfeld „Suchen … ⌘K“ + Status (Dokument – Überschrift ·
      Teil i/N · Badges „Split · links/rechts“, „Fassung vom …“, Vergleich, „● n geändert“, „Treffer 3/17 · n/p“)
- [x] Fußzeile mit den wichtigsten Tasten, kontextabhängig (Fassung/Vergleich, Split, TOC-/Griffband-Fokus)
- [x] Statusmeldung „KI-Fallback aus (…) – Regeln + Volltext aktiv“, wenn Jev nicht verfügbar (Titelleiste)
- [x] Toasts (sonner): Info 3 s / Warnung 5 s / Fehler 8 s, gestapelt (max. 4)
- [x] Ladezustand (Spinner in Reader/Seitentitel/Dialogen), UI blockiert nie (alle Bridge-Calls asynchron)
- [x] Fehler beim Öffnen → Fehler-Toast, kein Absturz
- [–] `q` beendet – **entfernt**: eine Einzeltaste beendet in einer GUI-App zu leicht versehentlich;
      `⌘Q` / `Strg+Q` / Menü beenden. Die Ansicht (Split) wird laufend gespeichert, nicht erst beim Beenden.
- [–] Layout 80×24 … breit – ersetzt durch frei ziehbare Spalten (Seitenleiste · TOC · Reader ·
      rechte Leiste, `Resizable`, Breiten gemerkt), Fenster mindestens 720×480
- [x] Bridge-Fehler (startet nicht / stirbt / Repo fehlt) → Hinweisfläche mit letzter stderr-Zeile,
      Repo, Befehl, „Neu starten“, „Repo wählen …“ (`test/bridge-client.test.ts`)
- [~] Native Menüleiste (Datei/Bearbeiten/Ansicht/Gehe zu/Fenster/Hilfe) aus der Keymap; Template
      baut auf der vps (`[smoke menu]`), Anzeige/Häkchen/Accelerators nur am Mac prüfbar
- [~] macOS-Titelleiste `hiddenInset` (Ampel links, Leiste ziehbar)

## Quick Search (`/`, `Strg+K`, `⌘K`)

- [x] Command-Dialog (shadcn `Command`), Eingabe oben, Hinweiszeile unten, Esc schließt immer
- [x] Live-„verstanden als“ (`parse`) mit Typ-Badge, Alternativ-Deutung („sonst: …“), „Jev versucht es genauer“
- [x] Verlauf „Zuletzt gesucht“ (30, gefiltert, 12 sichtbar), ↑↓ wählt, Enter sucht
- [~] Abweichung: der erste Eintrag ist „Suchen: <Eingabe>“ (Enter sucht die Eingabe); bei leerer
      Eingabe ist der letzte Verlaufseintrag vorausgewählt (Enter wiederholt ihn) – GUI-üblich (cmdk)
- [x] Spinner während der Suche, Hinweis „sucht … · Esc abbrechen“
- [x] Esc während der Suche bricht ab (Cancel an die Bridge) (`test/rpc.test.ts`)
- [x] Fehler/keine Treffer/Zeitüberschreitung (60 s) → Meldung im Dialog, Dialog bleibt offen
- [x] Kontext für Jev: offenes Gesetz/Dokument, Griffband (`searchContext`)
- [x] Ergebnis: direkt öffnen (Norm im Gesetz, Einzeldokument, Gesetz) oder Ergebnisliste (`test/flows.test.ts`)
- [x] Erfolgs-Toast mit Deutung

## Ergebnislisten

- [x] Typ-Badges in den TUI-Farben (Gesetz, Entsch., RS, BGBl, RV, Findok, BFG, Richtl., EU-*, EuGH, GA, COM, Volltext)
- [x] Gesetze zuerst, dann Treffer; Zeile einzeilig mit „…“
- [x] Tippen filtert (Filterfeld immer sichtbar – in der GUI auffindbarer als „erscheint beim ersten Tastendruck“)
- [x] Vorschau rechts (Badge, Titel, Untertitel, GZ, Datum, Snippet, Link → Browser)
- [x] Gesetz wählen bei mehrdeutiger Norm → `choose_law`; gemerkt erst nach Erfolg; leeres Gesetz → Liste ohne dieses Gesetz
- [x] Jev-Vorschläge (`jev_query`) → `run_query`
- [x] Fassungen in Listen: `c` / `d` (bei leerem Filter) **und** Buttons in der Vorschau; „Fassungen dieses §“ klappt auf (Enter/→/Leertaste/Button)

## Reader

- [x] **Durchgehender Textstrom des ganzen Gesetzes**: jede Bestimmung des TOC ist im Strom, geladene
      mit Text, die anderen als Platzhalter, die beim Hineinscrollen per `session_docs` nachladen
      (vorwärts und rückwärts, ohne Springen der Ansicht); virtualisiert (`@tanstack/react-virtual`,
      Block-Ebene), ABGB/ASVG bleiben flüssig. Gilt für Findok-Richtlinien, RV-Teile, EU-Rechtsakte
      (headless geprüft: ABGB § 879 → Bild↑×9 lädt §§ 878…853a, `G` → Art. 96 am Ende)
- [–] Kodex-Stil, `[` `]` Breite – wie in der TUI entfernt; Textbreite stattdessen in den Einstellungen (`ris_width`, 60–140 Zeichen)
- [x] Eine Spalte, höchstens ~96 Zeichen (Setting `ris_width`), Leseschrift Serif (umschaltbar auf Sans)
- [x] Rendering wie TUI: h1/h2/ptitle zentriert fett, h3 fett kursiv, meta/small/table gedämpft,
      quote kursiv, rz fett farbig, note kursiv farbig, li hängend eingerückt je Ebene, `indent`;
      Abstand vor Überschriften und zwischen Teilen; führendes `§ 1.`/`(1)` und `(2)` im Text fett
      (`test/segments.test.ts`)
- [~] Cursor = **Absatz** (Balken links): `j k ↑ ↓` Absatz weiter/zurück (lange Absätze scrollen erst),
      Klick setzt ihn, beim Scrollen bleibt er sichtbar. Der § unter dem Cursor bestimmt TOC-Zeile,
      Titelleiste, gemerkte Leseposition
- [–] `h l ← →` Zeichen, `w` `b` Wort – entfallen: in der GUI wählt man Text mit Maus/Shift+Pfeilen
      (native Auswahl); ein Zeichen-Cursor wäre ungewohnt
- [x] `Leertaste`/`Bild↓` Seite vor, `Shift+Leertaste`/`Bild↑` zurück (lädt am Rand automatisch); `g`/`G` Anfang/Ende des **ganzen** Gesetzes
- [x] `n` / `p` nächster/voriger § (Einzeldokument: nächste/vorige Gliederungsüberschrift)
- [~] `v` Auswahl starten/beenden: markiert ab dem Cursor-Absatz, `j`/`k` erweitern absatzweise
      (als echte DOM-Auswahl, also auch ⌘C); Esc hebt auf; zusätzlich Maus ziehen / Shift+Pfeile
- [x] `1`–`4` färben (gelb grün blau rosa), ohne Auswahl ganzer Absatz; Mehrabsatz-Auswahl in einem
      Schritt je Dokument (`marks_add` mit mehreren Spans); Ränder trimmt die Bridge (headless: v j j 3)
- [x] `x` entfernt Markierung unter Auswahl/Mauszeiger (Rechtsklick), sonst alle im Absatz, Toast
- [~] `c` Auswahl kopieren (sonst Absatz) über die Zwischenablage von Electron; ⌘C/Strg+C nativ
- [x] Markierungen werden nach Novelle wiedergefunden (Bridge) und erscheinen auf beiden Split-Seiten
- [~] Maus: Klick setzt Cursor, Ziehen markiert, Rad scrollt (nativ, flüssig statt 3 Zeilen)
- [x] Platzhalter-§ bei Ladefehler (Text im Strom, `o` → Browser), ein Toast je Fehler
- [~] `o` öffnet im Browser (`shell.openExternal`); Links im Fenster navigieren nie die App
- [–] Seitenanzeige „S. x/y“ → „Teil i/N“ (Position im ganzen Gesetz) + Scrollbalken
- [x] Anker-Sprung (`anchor`, z. B. Findok `estr rz 102`) setzt den Cursor auf den Absatz (headless geprüft)

## Split-Ansicht (`t`)

- [x] `t` (auch ⌘⇧D/Strg+Umschalt+D, Button, Menü) öffnet zwei Reader nebeneinander, beide zuerst
      am selben Dokument und Ort; `t` erneut schließt, die aktive Seite bleibt (`test/flows.test.ts`)
- [x] Seiten völlig unabhängig: Dokument, Cursor, Scrollen, `n`/`p`, Quick Search öffnet in der
      aktiven Seite, Strg+F je Seite (Suchleiste unten in der Seite), Verweise, Fassungen/Vergleich
- [x] Bridge-Antworten landen in der Seite, die gefragt hat (auch nach Fokuswechsel; Antwort für
      geschlossene Seite ändert nichts) (`test/flows.test.ts`)
- [~] `Tab` wechselt die Seite, Klick fokussiert, Rad scrollt die Seite unter dem Zeiger; aktive Seite:
      hervorgehobene Titelzeile (Punkt + Farbe), Titelleiste „Split · links/rechts“
- [x] Je Seite eigenes Inhaltsverzeichnis, folgt dem Cursor dieser Seite, Klick springt dort;
      `Strg+B` blendet aus; Breite ziehbar
- [–] „Im Split kein Griffband, keine Zusammenfassung“ – in der GUI bleibt die Seitenleiste
      (einklappbar, ⌘⇧B), die rechte Leiste gilt für die aktive Seite; „unter 60 Spalten kein Split“
      entfällt (Mindestfenstergröße, Spalten ziehbar)
- [x] Fassungsvergleich in einer Hälfte → Markup (Reader < 760 px), wieder side-by-side, wenn breit genug (headless geprüft)
- [x] Split + Dokumente beider Seiten + Fokus werden gemerkt und beim Neustart wiederhergestellt –
      **im TUI-Format** (Setting `split`), TUI und Desktop stellen gegenseitig wieder her (`test/flows.test.ts`)
- [x] Esc schließt den Split, wenn Esc sonst nichts zu tun hat (Dialog, Suchleiste, Auswahl,
      Treffer-Markierung, Fassung → § gehen vor) (`test/flows.test.ts`)
- [–] Dialoge über der ganzen Breite: in der GUI zentrierte Dialoge; die Strg+F-Leiste sitzt in der aktiven Seite
- [x] Zusätzlich (GUI): „In der anderen Seite öffnen“ im Kontextmenü von Text, TOC und Griffband; ⌘W schließt die aktive Seite
- [~] Optik hell/dunkel, Maus in zwei Seiten

## Inhaltsverzeichnis (links in jeder Seite)

- [x] TOC des Gesetzes, Einrückung nach Tiefe, Titel „ABGB · 1380“, „…“ solange unvollständig; virtualisiert
- [x] Volles TOC im Hintergrund (`session_toc`), dann Überschriften nachfüllen (`session_headings`, gestreamt)
- [~] Klick/Enter springt (lädt, wenn nicht im Strom); Tastaturfokus per Tab (↑↓ Bild↑↓ Pos1 Ende Enter Esc)
- [x] Einzeldokument: Gliederung (h1/h2) als TOC
- [x] `Strg+B`/`⌘B` TOC ein/aus
- [x] Der § unter dem **Cursor** ist markiert, steht in der Titelleiste, TOC scrollt mittig mit
      (nicht, solange man im TOC selbst scrollt oder es den Tastaturfokus hat)
- [x] Lange TOC-Titel einzeilig mit „…“ (Tooltip = ganzer Titel), volle Überschrift oben
- [x] Kontextmenü: Springen, In der anderen Seite öffnen, Bezeichnung kopieren

## Im Gesetz

- [x] `Strg+G` (⌘L) Sprung zu Bestimmung: `1295`, `§ 5a`, `Art. 7`, Wort der Überschrift (`session_find`, beim Tippen)
- [x] `Strg+F`/`⌘F` durchsucht das **ganze** Gesetz/Dokument (auch ungeladene Teile): Bezeichnungen,
      Überschriften, Text; Treffer gruppenweise während der Suche, Typspalte vom Kern (§ · Art. · Anl. ·
      Rz · Rn · Gliederung · Überschrift · Text) (`test/smoke.test.ts` gegen die echte Bridge)
- [x] Suchleiste unten in der Seite (Reader bleibt sichtbar): Enter springt zum ersten Treffer
      **hinter dem Cursor** (Umlauf mit Hinweis); danach `n`/↓/Enter bzw. `p`/↑/Shift+Enter; Zähler
      „3/17“ in Leiste, Titelleiste, Seitentitel; Cursor, TOC, Titelleiste folgen; Esc beendet, Cursor
      bleibt; `n`/`p` sind danach wieder § (`test/find.test.ts`, `test/flows.test.ts`, headless)
- [x] In allen Dokumenttypen (Sitzungen `session_search`, Einzeldokumente `doc_search`, Vergleich: beide Fassungen „links ·/rechts ·“)
- [x] Zusätzlich: ⌘G/⇧⌘G (Mac) bzw. F3/Umschalt+F3 nächster/voriger Treffer; Trefferzeilen anklickbar
- [ ] Landesrecht – wie in der TUI nicht im Kern

## Griffband / Projekte (Seitenleiste)

- [x] Griffband als Liste in der Seitenleiste: Registerfarbe je Eintrag (TUI-Farben), aktives hervorgehoben, Kürzel 1–9
- [x] `Alt+1…9` (Mac zusätzlich `⌘1…9`) öffnet Register (Gesetz: zuletzt gelesene Stelle)
- [x] `+` (⌘D) aktuelles Gesetz/Dokument ins Projekt
- [x] Entf im Griffband (Tastaturfokus) entfernt; Kontextmenü: Öffnen, In der anderen Seite öffnen,
      Nach oben/unten, In Projekt kopieren/verschieben (neues Bridge-Op `item_copy`, pytest), Entfernen
- [x] `Strg+P`/`⌘P` Projekte: Liste mit Zähler, ● aktuell, Enter öffnet, Neues per Name, Entf 2× löscht; Projektwahl auch im Dropdown oben in der Seitenleiste
- [x] `Tab` Fokus Griffband → Inhalt → Text (ohne Split)
- [x] ⌘W (Mac) / Strg+F4: Register des offenen Dokuments aus dem Griffband (im Split: aktive Seite zu) – nie das Fenster
- [x] Zusätzlich: „Zuletzt gesucht“ (aus `library.history`) und Watchlist in der Seitenleiste

## Markierungsübersicht (`m`)

- [x] Alle Markierungen mit Farbe, Fundstelle, Text; tippen filtert; Vorschau mit Farbname + Notiz
- [x] Entf (oder Button) löscht, auch im offenen Text sofort weg
- [x] Enter öffnet die Fundstelle (`highlight_open`)

## Command Palette (`F2`, `⌘⇧P`), Hilfe (`?`, `F1`), Theme

- [x] Palette: alle Befehle der Keymap (Titel, Beschreibung, Tastenkürzel), tippen filtert
- [x] Hilfe aus derselben Keymap generiert (plattformgerechte Tasten), Quick-Search-Beispiele, Maus
- [x] Theme hell/dunkel/automatisch (System), `Strg+T` wechselt und merkt (Setting `theme`, mit der TUI geteilt),
      `RIS_NAVIGATOR_THEME` > gespeichert > System
- [–] OSC-11-Erkennung – ersetzt durch das System-Theme (`nativeTheme`)
- [x] Kontraste Marker/Badges/Register (`test/theme.test.ts`)
- [x] Einstellungen (⌘, / Strg+,): Darstellung, Leseschrift, Textbreite, Vergleichsansicht, Start mit Suche, Repo/Bridge

## Quellen

- [x] Entscheidungen + shrinkwrap.legal-Zusammenfassung in der rechten Leiste (asynchron, `s` ein/aus,
      „KI-generiert · ohne Gewähr“) (headless: 4 Ob 8/25t)
- [x] Findok: Richtlinien als Sitzung mit Rz-Anker, BFG/BMF, aus Griffband/Markierungen wieder öffnbar (headless: EStR Rz 102)
- [x] Regierungsvorlagen: Überblick + Dokumente als Teile (`n`/`p`), `r` → Gesetze/BGBl (headless: RV 958/XXVII)
- [x] EU: Rechtsakte (Artikel-Navigation), Verträge, EuGH, `r` → Fassungen + EuGH (headless: Art 6 DSGVO)
- [x] `r` Verweise (Dialog) und zusätzlich die rechte Leiste „Verweise“ (folgt dem Cursor-§)
- [x] Jev-Status in der Titelleiste / im Quick-Search-Dialog

## Neu (wie TUI Schritt 3/4)

- [x] „geändert durch BGBl …“ in den Verweisen, Sprung ins BGBl, Historie aufklappbar
- [x] Fassung zum Stichtag (`D`), Titelleiste „Fassung vom …“
- [x] Fassungen eines § (`f`), `<` `>` blättern, Diff (`d`) wortweise (rot durchgestrichen / grün unterstrichen),
      „Keine frühere Fassung im RIS“, Spannen von der Bridge
- [x] **Fassungsvergleich**: `c` in einer Fassung, `s` side-by-side ↔ Markup (Setting `compare_layout`,
      mit der TUI geteilt); side-by-side als Zeilenpaare (Absätze stehen immer gleich hoch), links rot,
      rechts grün; Titel „Fassung 01.03.1991 ↔ geltend · +283 −23 · side-by-side“; zu schmal → Markup + Hinweis;
      Strg+F in beiden Fassungen; Markieren im Vergleich gesperrt (`test/flows.test.ts`, headless § 107 StGB)
- [~] Fassungsvergleich: Farben/Lesbarkeit hell + dunkel am echten Bildschirm
- [x] Judikatur zum § (`J`), neueste zuerst nach Entscheidungsdatum, gestreamt
- [x] Watchlist: `W` §, Gesetz (Palette/Menü), Start-Check asynchron, Badge „● n geändert“, Übersicht (`Strg+W`) → Diff, gesehen, entfernen, jetzt prüfen
- [~] Zitat in die Zwischenablage (`y`, ⌘⇧C)

## Bedienung (Brief)

- [x] Eine zentrale Keymap (`src/shared/keymap.ts`) → Tasten, Hilfe, Palette, Menü-Accelerators, Tooltips (`test/keymap.test.ts`:
      keine Doppelbelegung ohne sich ausschließende Bedingung, Mac/Windows/Linux-Darstellung)
- [x] Einzeltasten nur ohne fokussiertes Eingabefeld; ⌘/Strg-Kombis auch dort (nur `global`-Befehle)
- [~] Kontextmenüs im Text (Markieren 1–4, entfernen, kopieren, Zitat, Verweise, Fassungen, Diff,
      Vergleich, Judikatur, beobachten, Browser, Split, Griffband), im TOC, im Griffband, in der Watchlist
      (öffnet headless, Bedienung am Mac prüfen)
- [~] Buttons mit Tooltips inkl. Tastenkürzel (Titelleiste, Suchleiste, Seitenleiste)
