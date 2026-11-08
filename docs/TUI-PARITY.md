# TUI-Parität: Textual → Bubble Tea

Abnahmekriterium für die Go-App (`apps/tui`, Binary `ris`). Quelle: Textual-App (nach Parität
entfernt; Stand vorher: `git show d12b913:apps/tui-textual/...`)
(`apps/tui-textual/src/ris_tui/*`, Stand tui-eurlex) plus die TUI-Änderungen aus `mac-wip`
(Commit 282143a; dort nur in Textual umgesetzt, beim Merge nicht übernommen, sondern hier
inventarisiert und direkt in Go gebaut).

Legende: `[x]` in Go umgesetzt, per `go test` (Fake-Bridge) bzw. Headless-Smoke-Test mit echter
Bridge/RIS auf der vps geprüft · `[~]` umgesetzt, nur am
echten Terminal prüfbar (Mac-Checkliste in der Handoff-Note) · `[ ]` offen · `[–]` bewusst entfernt.
Quelle in Klammern: **T** = Textual/tui-eurlex, **M** = mac-wip, **N** = neu laut Brief.

## Start / Rahmen

- [x] (T) Start öffnet Quick Search sofort (Setting `start_search`, Standard an)
- [x] (T) Kopfzeile einzeilig: `⌕ Suche /` + Status (Dokument – Überschrift · Modus · Seite)
- [x] (T) Fußzeile mit den wichtigsten Tasten (kontextabhängig)
- [x] (T) Statusmeldung „KI-Fallback aus (…) – Regeln + Volltext aktiv“, wenn Jev nicht verfügbar
- [x] (T) Toasts (Info/Warnung/Fehler) mit Timeout, mehrere gestapelt
- [x] (T) Ladezustand im Reader (Spinner), UI blockiert nie (alle Bridge-Calls asynchron)
- [x] (T) Fehler beim Öffnen → Fehler-Toast, kein Absturz, kein Hängen
- [x] (T) `q` / `Strg+Q` beendet, speichert Ansicht (jetzt: Split-Ansicht + Dokumente; Kodex-Modus/Spaltenbreiten entfallen)
- [x] (T) Layout 80×24 bis breit: schmale TOC ab < 110 Spalten, Griffband/TOC/Zusammenfassung
      passen sich an; (M) Griffband < 70, TOC < 88, Zusammenfassung < 134 schmal
- [x] (N) Bridge-Fehler (Prozess stirbt / startet nicht) → klare Meldung statt Absturz

## Quick Search (`/`, `Strg+K`)

- [x] (T) Overlay mit Rahmen, Titel oben, Tastenhinweise als gedimmte letzte Zeile im Rahmen
      (unterer Rand durchgehend), Eingabefeld über die volle Innenbreite, Esc schließt immer
      (`TestOverlayFramesClean`, alle Overlays bei 80×24 und 120×36)
- [x] (T) Live-„verstanden als“ beim Tippen (offline-Parser) mit Typ-Badge, Alternativ-Deutung
      („sonst: …“), Hinweis „Jev versucht es genauer“ bei Volltext
- [x] (T) Verlauf „Zuletzt gesucht“ (30), gefiltert nach Eingabe, ↑↓ wählt, Enter sucht
- [x] (T) Spinner während der Suche, Hinweis „sucht … · Esc abbrechen“
- [x] (T) Esc während der Suche bricht ab (Cancel an die Bridge)
- [x] (T) Fehler/keine Treffer/Zeitüberschreitung (60 s) → Meldung im Overlay, Overlay bleibt offen
- [x] (T) Kontext für Jev: offenes Gesetz/Dokument, Griffband, zuletzt gesuchte Gesetze
- [x] (T) Ergebnis: direkt öffnen (Norm im Gesetz, Einzeldokument, Gesetz) oder Ergebnisliste
- [x] (T) Erfolgs-Toast mit Deutung (`§ 879 ABGB · Notiz`)

## Ergebnislisten

- [x] (T) Typ-Badges (Gesetz, Entsch., RS, BGBl, RV, Findok, BFG, Richtl., EU-*, EuGH, GA, COM, Volltext)
- [x] (T) Gesetze zuerst, dann Treffer; Zeile einzeilig mit „…“
- [x] (T) Tippen filtert (Filterfeld erscheint ab > 6 Einträgen bzw. beim ersten Tastendruck)
- [x] (T) Vorschau des markierten Eintrags (rechts ab 110 Spalten, sonst darunter)
- [x] (T) Gesetz wählen bei mehrdeutiger Norm → Norm in diesem Gesetz; Wahl wird erst nach
      erfolgreichem Öffnen gemerkt; leeres Gesetz → zurück zur Liste ohne dieses Gesetz
- [x] (T) Jev-Vorschläge (`jev_query`) → Query ausführen

## Reader

- [x] (T) Durchgehender Textstrom mehrerer §§ (Parts), Nachladen vorwärts/rückwärts (je 4)
- [–] (T) ~~Kodex-Stil: mehrspaltig, seitenweise~~ – **entfernt** (Brief tui-split); gespeichertes `mode=kodex` wird ignoriert
- [x] (T) RIS-Stil: eine Spalte (Standard 96, Setting `ris_width` wird gelesen), zeilenweises Scrollen
- [–] (T) ~~`t` Kodex ↔ RIS, `[` `]` Breite~~ – entfernt; `t` ist jetzt die Split-Ansicht
- [x] (T) Rendering: h1 fett+unterstrichen zentriert, h2/ptitle fett zentriert, h3 fett kursiv,
      meta/small/table gedimmt, quote kursiv, rz fett farbig, note kursiv farbig;
      li mit hängendem Einzug je Ebene, Einzug per `indent`; Leerzeile vor Überschriften und
      zwischen Parts; führendes `§ 1.`/`(1)` fett, `(2)` im Text fett
- [x] (T) Cursor: `j k ↑ ↓` Zeile (Spalte gemerkt), `h l ← →` Zeichen, `w` `b` Wort, `g`/`G` Anfang/Ende
- [~] (T) `Leertaste`/`Bild↓` Seite vor, `Shift+Leertaste`/`Bild↑` zurück; am Ende → nachladen
- [x] (T) `n` / `p` nächster/voriger § (lädt nach, wenn am Rand)
- [x] (T) `v` Auswahl starten/beenden, Esc hebt auf; Auswahl invertiert+unterstrichen
- [x] (T) `1`–`4` färben (gelb grün blau rosa), ohne Auswahl ganzer Absatz, Ränder getrimmt
- [x] (M) Mehrabsatz-Auswahl wird in einem Schritt gespeichert (`highlights_add`, Multi-Span)
- [x] (T) `x` entfernt Markierung unter dem Cursor (sonst alle im Absatz), Toast
- [~] (T) `c` Auswahl kopieren (OSC 52)
- [x] (T) Markierungen werden nach Novelle über den Text wiedergefunden (Bridge, re-anchoring)
- [~] (T) Maus: Klick setzt Cursor, Ziehen markiert, Rad scrollt 3 Zeilen
- [x] (T) Platzhalter-§ bei Ladefehler (Text im Strom, `o` → Browser), ein Toast je Fehler/Gesetz
- [x] (T) `o` öffnet Dokument im Browser (RIS/Findok/Parlament/EUR-Lex-Link)
- [x] (M) Seitenanzeige „S. x/y“ (Kodex-Modusanzeige entfällt)
- [x] (T) Anker-Sprung (`anchor`, z. B. Findok-Rz) setzt Cursor auf den passenden Absatz

## Split-Ansicht (`t`, Brief tui-split)

- [x] (N) `t` öffnet zwei Reader nebeneinander (je halbe Breite, Trenner `│`), beide zuerst am
      selben Dokument und Ort; `t` erneut schließt, die aktive Seite bleibt, Layout wie vorher
      (`TestSplitOpenCloseNoTOC`, Golden `split-80x24`/`split-120x36`, teatest `TestTeaSplit`)
- [x] (N) Seiten völlig unabhängig: Dokument, Cursor, Scrollen, `n`/`p`, Quick Search öffnet in
      der aktiven Seite, Strg+F (eigene Suche je Seite, Tab beendet die Leiste), Verweise,
      Fassungen/Vergleich, Auswahl/Kopieren, Esc zum § (`TestSplitIndependentNavigationAndSearch`)
- [x] (N) Bridge-Antworten landen in der Seite, die gefragt hat (auch nach Fokuswechsel; Antwort
      für geschlossene Seite ändert nichts) (`TestSplitAnswerGoesToAskingSide`)
- [x] (N) `Tab` wechselt die Seite, Mausklick fokussiert, Rad scrollt die Seite unter dem Zeiger;
      aktive Seite: hervorgehobene Titelzeile `▶`, Kopfzeile „Split · links/rechts“ + Dokument
- [x] (N) Im Split kein Griffband, keine Zusammenfassung; **je Seite eigenes Inhaltsverzeichnis**
      links neben dem Text, folgt dem Cursor dieser Seite, Klick springt dort – nur wenn der Text
      ≥ 60 Spalten behält (ab ~175 Spalten), sonst automatisch ausgeblendet, beim Breiterziehen
      wieder da; `Strg+B` ein/aus (zu schmal: Hinweis) (`TestSplitTOCPerSide`, Goldens
      `split-toc-180x40`, `split-notoc-160x40`; schmal: `split-120x36`)
- [x] (N) Fassungsvergleich in einer Hälfte → Markup (< 100 Spalten je Seite), nach dem Schließen
      wieder side-by-side; ab 201 Spalten bleibt side-by-side (`TestSplitCompareFallsBackToMarkup`)
- [x] (N) Schmale Terminals: 80×24, 60×20 passen; unter 60 Spalten öffnet der Split nicht
      (`TestSplitNarrowTerminal`)
- [x] (N) Split + Dokumente beider Seiten + Fokus werden beim Neustart wiederhergestellt
      (Setting `split`) (`TestSplitRestoredAfterRestart`, pytest `test_hello_lists_split_setting_not_kodex`)
- [x] (N) **Esc schließt den Split** (aktive Seite bleibt, wie `t`), aber nur wenn Esc sonst nichts
      zu tun hat – Overlay, Strg+F-Leiste, Auswahl, Treffer-Markierung, Fassung/Vergleich (→ §)
      gehen vor; Fußzeile „t/Esc Split zu“ (Brief tui-split-polish) (`TestSplitEscClosesOnlyWhenIdle`,
      `TestSplitEscInFassungGoesToLawFirst`, teatest `TestTeaSplitEsc` mit Goldens
      `split-esc-kept-120x34`, `split-esc-closed-120x34`)
- [x] (N) Overlays und Strg+F-Leiste im Split über der ganzen Breite (bewusst so; Variante „nur
      über der aktiven Hälfte“ vom User verworfen)
- [x] (N) Hilfe `?`, Fußzeile, F2 („Split-Ansicht ein/aus“, „Split: andere Seite“), README, DESIGN
- [~] (N) Optik im echten Terminal (Titelzeilen-Farbe hell/dunkel, Trenner), Maus in zwei Seiten

## Inhaltsverzeichnis (links)

- [x] (T) TOC des Gesetzes, Einrückung nach Tiefe, Titel „ABGB · 1502“, „…“ solange unvollständig
- [x] (T) Volles TOC im Hintergrund laden, dann Überschriften langsam nachfüllen (≤ 400, nah zuerst)
- [x] (T) Enter auf TOC-Eintrag springt (lädt, wenn nicht im Strom)
- [x] (T) Einzeldokument: Gliederung (h1/h2) als TOC
- [x] (T) `Strg+B` TOC ein/aus
- [x] (N/M) **TOC-Sync-Bug gelöst**: der § unter dem **Cursor** bestimmt markierte TOC-Zeile,
      Kopfzeile und TOC-Scroll (mittig) – bei Cursor, Scrollen, `n`/`p`, Seite, Sprung aus Suche
      (teatest `TestTOCFollowsCursor` mit StPO-Szenario § 238/240/115h)
- [x] (N/M) Lange TOC-Titel einzeilig mit „…“, volle Überschrift in der Kopfzeile

## Im Gesetz (mac-wip)

- [x] (M) `Strg+G` Sprung zu Bestimmung: `1295`, `§ 5a`, `§ 25 a`, `Art. 7`; filtert TOC nach
      Nummer oder Überschrift; wartet auf vollständiges TOC
- [x] (M) `Strg+F` Volltext im offenen Gesetz ab Leseposition, Treffer erscheinen gruppenweise
      während des Ladens (max. 250), Enter öffnet Treffer und hebt Fundstelle temporär hervor,
      Esc entfernt die Hervorhebung
- [x] (N) `Strg+F` durchsucht das **ganze Gesetz** (auch nicht geladene §§, aus Cache/RIS):
      §-/Artikel-/Anlage-Bezeichnungen (`§ 879`, `879a`, `§879`, `Art. 7`, `Anlage 2`),
      Überschriften (TOC-§-Überschriften, Teil/Hauptstück/Abschnitt im Text) und Text;
      Treffer mit Typ (§ · Überschrift · Text) und Kontext
- [x] (N) Suchleiste unten angedockt (Reader bleibt sichtbar): Enter springt zum nächsten
      Treffer **hinter dem Cursor** (am Ende Umlauf zum Anfang mit Hinweis); danach
      `n`/↓/Enter nächster, `p`/↑/Shift+Enter voriger Treffer, Zähler „3/17“ in Leiste und
      Kopfzeile; Cursor, TOC und Kopfzeile folgen jedem Sprung; Esc beendet, Cursor bleibt beim
      Treffer, `n`/`p` wieder §; Fußzeile/Hilfe zeigen „n/p Treffer“ bzw. „n/p §“
      (teatest `TestTeaFindBar`, `TestFindBar*`)
- [x] (N) Strg+F in **allen Dokumenttypen** mit demselben Verhalten (Enter = nächster Treffer
      hinter dem Cursor, `n`/`p`, Zähler, Cursor + Inhaltsverzeichnis/Gliederung + Kopfzeile folgen,
      Esc → `n`/`p` normal). Einzeldokumente (`doc_search`): OGH-Entscheidung + Rechtssatz,
      VfGH, VwGH, BVwG, BFG, EuGH-Urteil, BGBl (authentisch + PDF-Archiv); Sitzungen
      (`session_search`, alle Teile, auch nicht geladene): Findok-Richtlinie, Regierungsvorlage
      (Überblick, Gesetzestext, Erläuterungen …), EU-Rechtsakt. Bezeichnungen je Typ: `Rz 102`
      (Findok), `Rn 45` (EuGH, auch VwGH „1 Der …“), `§ 2` / `Artikel I` als Zeilenanfang
      (BGBl), `Art. 6` (EU), Gliederungs-Einträge im TOC; Typspalte vom Kern (§ · Art. · Anl. ·
      Rz · Rn · Gliederung · Überschrift · Text) (pytest `test_doc_search.py`, go
      `TestFindInEveryDocumentType` auf echten Dokumenten `tests/fixtures/docs`)
- [ ] (N) Landesrecht: kann der Reader (noch) nicht öffnen – kein RIS-Landesrecht im Kern;
      LVwG-Entscheidungen sind Entscheidungen und damit abgedeckt
- [~] (N) Shift+Enter (nur Terminals mit Kitty-Tastaturprotokoll; sonst `p`/↑)

## Griffband / Projekte

- [x] (T) Griffband links: farbiges Register je Eintrag, aktives invertiert, Nummer 1–9
- [x] (T) `Alt+1…9` öffnet Register (Gesetz: zuletzt gelesene Stelle)
- [x] (T) `+` aktuelles Gesetz/Dokument ins Projekt
- [x] (T) Entf im Griffband entfernt Register
- [x] (T) `Strg+P` Projekte: Liste mit Zähler, ● aktuell, Enter öffnen, Neues per Name,
      Entf 2× löscht (Bestätigung), letztes Projekt gemerkt, „Allgemein“ als Standard
- [x] (T) `Tab` Fokus Griffband → Inhalt → Text

## Markierungsübersicht (`m`)

- [x] (T) Alle Markierungen mit Farbe, Fundstelle, Text; tippen filtert; Vorschau mit Farbname + Notiz
- [x] (T) Entf löscht (auch im offenen Text sofort weg)
- [x] (T) Enter öffnet Fundstelle (Gesetz am §, Einzeldokument aus gespeicherter Info)

## Command Palette (`F2`), Hilfe (`?`, `F1`), Theme

- [x] (T) Palette: Darstellung hell/dunkel/automatisch, Projekte, Markierungen, Hilfe, Beenden
      (+ neu: Watchlist, Fassung zum Stichtag, Judikatur, Zitat kopieren); tippen filtert
- [x] (T) Hilfe-Overlay mit allen Tasten, scrollbar, Esc/q/? schließt
- [x] (T) Theme hell/dunkel, `Strg+T` wechselt und merkt (Setting `theme`),
      `RIS_NAVIGATOR_THEME=dark|light|auto` > gespeichert > `COLORFGBG` > OSC 11 > dunkel
- [~] (T) OSC-11-Erkennung im echten Terminal
- [x] (T) Kontraste der Badge-/Markerfarben (Go-Test wie `tests/test_theme.py`)

## Quellen

- [x] (T) Entscheidungen + shrinkwrap.legal-Zusammenfassung rechts (lädt asynchron, `s` ein/aus,
      „KI-generiert · ohne Gewähr“, Rechtssätze ohne Zusammenfassung)
- [x] (T) Findok: Richtlinien als Sitzung (Rz-Cursor), BFG/UFS/BMF-GZ, Einzeldokumente aus
      Griffband/Markierungen wieder öffnbar
- [x] (T) Regierungsvorlagen: Überblick + Dokumente per `n`/`p`, `r` → betroffene Gesetze
      (flexionstolerant) / BGBl
- [x] (T) EU: Rechtsakte (konsolidiert, Artikel-Navigation), Verträge, EuGH/EuG/GA, Erwägungsgründe,
      `r` → Fassungen + EuGH-Rspr.
- [x] (T) `r` Verweise: § → Judikatur; RV → Gesetze/BGBl; EU → Fassungen
- [x] (T) Jev-Fallback-Status (verfügbar/aus + Grund) in Statuszeile/Overlay

## Neu (Brief Schritt 3/4)

- [x] (N) Verweise eines § zeigen „geändert durch BGBl. I Nr. 110/2025 (in Kraft 01.01.2026)“,
      Sprung ins BGBl; Historie aller Fassungen aufklappbar
- [x] (N) Fassung zum Stichtag (§/Gesetz), Kopfzeile „Fassung vom …“
- [x] (N) Frühere/spätere Fassung eines § blättern, Diff (wortweise, rot/grün +
      durchgestrichen/unterstrichen); `d` im Text = Diff zur vorigen Fassung, ohne frühere
      Fassung Hinweis „Keine frühere Fassung im RIS“; Spannen „A – heute“ nur bei der
      geltenden, künftige „ab …“
- [x] (N) **Fassungsvergleich** (Brief tui-fassungsvergleich): in einer älteren Fassung `c` =
      Vergleich mit der geltenden, `s` = side-by-side ↔ Markup (Setting `compare_layout`);
      side-by-side: links angeschaute, rechts geltende Fassung, Absätze zeilengleich
      ausgerichtet, links rot/durchgestrichen, rechts grün/unterstrichen; Markup wie der Diff;
      geltende Fassung → kein Vergleich, Hinweis „Geltende Fassung – nichts zu vergleichen“;
      `<` `>` blättern im Vergleich; Kopfzeile „Fassung 01.03.1991 ↔ geltend · +283 −23 ·
      side-by-side“; < 100 Spalten automatisch Markup + Hinweis (auch beim Verkleinern),
      Inhaltsverzeichnis/Zusammenfassung weichen den Spalten; gleiche Umschaltung für `d` und den
      Watchlist-Diff; Strg+F sucht in beiden Fassungen (Liste „links ·“/„rechts ·“), Cursor/
      Auswahl/Kopieren rechts, Markieren im Vergleich gesperrt; Fassungen aus `r` kennen jetzt
      alle Fassungen (`c`, `<` `>`) (pytest `test_compare.py` auf § 1 MRG, § 107 StGB,
      § 879 ABGB; go `TestCompare*`, `TestTeaCompareToggle`, Goldens `compare-*`)
- [~] (N) Fassungsvergleich: Farben/Lesbarkeit side-by-side hell + dunkel, Maus in zwei Spalten
- [x] (N) Judikatur-Panel zum § (neueste zuerst nach **Entscheidungsdatum** – bei
      Rechtssätzen das der Stammentscheidung, nicht das RIS-Änderungsdatum; Öffnen, gecacht, lazy)
- [x] (N) Watchlist: § / Gesetz beobachten, Start-Check asynchron, Badge, „Geändert seit letztem
      Besuch“ → Diff
- [~] (N) Zitat in die Zwischenablage (OSC 52): `§ 879 ABGB idF BGBl I 2018/32`

## Hinweise zur Abnahme

- `[~]` braucht ein echtes Terminal (Mac): Maus, OSC 52 (Clipboard), OSC 11 (Hintergrund),
  `Shift+Leertaste` (nur Terminals mit Kitty-Tastaturprotokoll melden Shift+Space; sonst `Bild↑`).
- Farben/Kontraste sind per Test geprüft (`TestThemeToggleAndContrast`), das Aussehen selbst
  (hell/dunkel, Diff rot/grün + durchgestrichen/unterstrichen) muss am Mac angesehen werden.
