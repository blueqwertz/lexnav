# TUI-Parität: Textual → Bubble Tea

Abnahmekriterium für die Go-App (`apps/tui`, Binary `ris`). Quelle: Textual-App
(`apps/tui-textual/src/ris_tui/*`, Stand tui-eurlex) plus die TUI-Änderungen aus `mac-wip`
(Commit 282143a; dort nur in Textual umgesetzt, beim Merge nicht übernommen, sondern hier
inventarisiert und direkt in Go gebaut).

Legende: `[x]` in Go umgesetzt und per `go test` abgedeckt (headless) · `[~]` umgesetzt, nur am
echten Terminal prüfbar (Mac-Checkliste in der Handoff-Note) · `[ ]` offen.
Quelle in Klammern: **T** = Textual/tui-eurlex, **M** = mac-wip, **N** = neu laut Brief.

## Start / Rahmen

- [ ] (T) Start öffnet Quick Search sofort (Setting `start_search`, Standard an)
- [ ] (T) Kopfzeile einzeilig: `⌕ Suche /` + Status (Dokument – Überschrift · Modus · Seite)
- [ ] (T) Fußzeile mit den wichtigsten Tasten (kontextabhängig)
- [ ] (T) Statusmeldung „KI-Fallback aus (…) – Regeln + Volltext aktiv“, wenn Jev nicht verfügbar
- [ ] (T) Toasts (Info/Warnung/Fehler) mit Timeout, mehrere gestapelt
- [ ] (T) Ladezustand im Reader (Spinner), UI blockiert nie (alle Bridge-Calls asynchron)
- [ ] (T) Fehler beim Öffnen → Fehler-Toast, kein Absturz, kein Hängen
- [ ] (T) `q` / `Strg+Q` beendet, speichert Ansicht (Modus, Spaltenbreiten)
- [ ] (T) Layout 80×24 bis breit: schmale TOC ab < 110 Spalten, Griffband/TOC/Zusammenfassung
      passen sich an; (M) Griffband < 70, TOC < 88, Zusammenfassung < 134 schmal
- [ ] (N) Bridge-Fehler (Prozess stirbt / startet nicht) → klare Meldung statt Absturz

## Quick Search (`/`, `Strg+K`)

- [ ] (T) Overlay mit Rahmen, Titel oben, Tastenhinweise unten, Esc schließt immer
- [ ] (T) Live-„verstanden als“ beim Tippen (offline-Parser) mit Typ-Badge, Alternativ-Deutung
      („sonst: …“), Hinweis „Jev versucht es genauer“ bei Volltext
- [ ] (T) Verlauf „Zuletzt gesucht“ (30), gefiltert nach Eingabe, ↑↓ wählt, Enter sucht
- [ ] (T) Spinner während der Suche, Hinweis „sucht … · Esc abbrechen“
- [ ] (T) Esc während der Suche bricht ab (Cancel an die Bridge)
- [ ] (T) Fehler/keine Treffer/Zeitüberschreitung (60 s) → Meldung im Overlay, Overlay bleibt offen
- [ ] (T) Kontext für Jev: offenes Gesetz/Dokument, Griffband, zuletzt gesuchte Gesetze
- [ ] (T) Ergebnis: direkt öffnen (Norm im Gesetz, Einzeldokument, Gesetz) oder Ergebnisliste
- [ ] (T) Erfolgs-Toast mit Deutung (`§ 879 ABGB · Notiz`)

## Ergebnislisten

- [ ] (T) Typ-Badges (Gesetz, Entsch., RS, BGBl, RV, Findok, BFG, Richtl., EU-*, EuGH, GA, COM, Volltext)
- [ ] (T) Gesetze zuerst, dann Treffer; Zeile einzeilig mit „…“
- [ ] (T) Tippen filtert (Filterfeld erscheint ab > 6 Einträgen bzw. beim ersten Tastendruck)
- [ ] (T) Vorschau des markierten Eintrags (rechts ab 110 Spalten, sonst darunter)
- [ ] (T) Gesetz wählen bei mehrdeutiger Norm → Norm in diesem Gesetz; Wahl wird erst nach
      erfolgreichem Öffnen gemerkt; leeres Gesetz → zurück zur Liste ohne dieses Gesetz
- [ ] (T) Jev-Vorschläge (`jev_query`) → Query ausführen

## Reader

- [ ] (T) Durchgehender Textstrom mehrerer §§ (Parts), Nachladen vorwärts/rückwärts (je 4)
- [ ] (T) Kodex-Stil: mehrspaltig, Spaltenbreite (Standard 46), seitenweises Blättern, `│`-Trenner
- [ ] (T) RIS-Stil: eine Spalte (Standard 96), zeilenweises Scrollen
- [ ] (T) `t` Kodex ↔ RIS, `[` `]` Breite (gemerkt)
- [ ] (T) Rendering: h1 fett+unterstrichen zentriert, h2/ptitle fett zentriert, h3 fett kursiv,
      meta/small/table gedimmt, quote kursiv, rz fett farbig, note kursiv farbig;
      li mit hängendem Einzug je Ebene, Einzug per `indent`; Leerzeile vor Überschriften und
      zwischen Parts; führendes `§ 1.`/`(1)` fett, `(2)` im Text fett
- [ ] (T) Cursor: `j k ↑ ↓` Zeile (Spalte gemerkt), `h l ← →` Zeichen, `w` `b` Wort, `g`/`G` Anfang/Ende
- [ ] (T) `Leertaste`/`Bild↓` Seite vor, `Shift+Leertaste`/`Bild↑` zurück; am Ende → nachladen
- [ ] (T) `n` / `p` nächster/voriger § (lädt nach, wenn am Rand)
- [ ] (T) `v` Auswahl starten/beenden, Esc hebt auf; Auswahl invertiert+unterstrichen
- [ ] (T) `1`–`4` färben (gelb grün blau rosa), ohne Auswahl ganzer Absatz, Ränder getrimmt
- [ ] (M) Mehrabsatz-Auswahl wird in einem Schritt gespeichert (`highlights_add`, Multi-Span)
- [ ] (T) `x` entfernt Markierung unter dem Cursor (sonst alle im Absatz), Toast
- [ ] (T) `c` Auswahl kopieren (OSC 52)
- [ ] (T) Markierungen werden nach Novelle über den Text wiedergefunden (Bridge, re-anchoring)
- [ ] (T) Maus: Klick setzt Cursor, Ziehen markiert, Rad scrollt (Kodex: Seite, RIS: 3 Zeilen)
- [ ] (T) Platzhalter-§ bei Ladefehler (Text im Strom, `o` → Browser), ein Toast je Fehler/Gesetz
- [ ] (T) `o` öffnet Dokument im Browser (RIS/Findok/Parlament/EUR-Lex-Link)
- [ ] (M) Kodex-Status „S. x/y (geladen)“, Modus „Kodex n×Breite“
- [ ] (T) Anker-Sprung (`anchor`, z. B. Findok-Rz) setzt Cursor auf den passenden Absatz

## Inhaltsverzeichnis (links)

- [ ] (T) TOC des Gesetzes, Einrückung nach Tiefe, Titel „ABGB · 1502“, „…“ solange unvollständig
- [ ] (T) Volles TOC im Hintergrund laden, dann Überschriften langsam nachfüllen (≤ 400, nah zuerst)
- [ ] (T) Enter auf TOC-Eintrag springt (lädt, wenn nicht im Strom)
- [ ] (T) Einzeldokument: Gliederung (h1/h2) als TOC
- [ ] (T) `Strg+B` TOC ein/aus
- [ ] (N/M) **TOC-Sync-Bug gelöst**: der § unter dem **Cursor** bestimmt markierte TOC-Zeile,
      Kopfzeile und TOC-Scroll (mittig) – bei Cursor, Scrollen, `n`/`p`, Seite, Sprung aus Suche
      (teatest `TestTOCFollowsCursor` mit StPO-Szenario § 238/240/115h)
- [ ] (N/M) Lange TOC-Titel einzeilig mit „…“, volle Überschrift in der Kopfzeile

## Im Gesetz (mac-wip)

- [ ] (M) `Strg+G` Sprung zu Bestimmung: `1295`, `§ 5a`, `§ 25 a`, `Art. 7`; filtert TOC nach
      Nummer oder Überschrift; wartet auf vollständiges TOC
- [ ] (M) `Strg+F` Volltext im offenen Gesetz ab Leseposition, Treffer erscheinen gruppenweise
      während des Ladens (max. 250), Enter öffnet Treffer und hebt Fundstelle temporär hervor,
      Esc entfernt die Hervorhebung

## Griffband / Projekte

- [ ] (T) Griffband links: farbiges Register je Eintrag, aktives invertiert, Nummer 1–9
- [ ] (T) `Alt+1…9` öffnet Register (Gesetz: zuletzt gelesene Stelle)
- [ ] (T) `+` aktuelles Gesetz/Dokument ins Projekt
- [ ] (T) Entf im Griffband entfernt Register
- [ ] (T) `Strg+P` Projekte: Liste mit Zähler, ● aktuell, Enter öffnen, Neues per Name,
      Entf 2× löscht (Bestätigung), letztes Projekt gemerkt, „Allgemein“ als Standard
- [ ] (T) `Tab` Fokus Griffband → Inhalt → Text

## Markierungsübersicht (`m`)

- [ ] (T) Alle Markierungen mit Farbe, Fundstelle, Text; tippen filtert; Vorschau mit Farbname + Notiz
- [ ] (T) Entf löscht (auch im offenen Text sofort weg)
- [ ] (T) Enter öffnet Fundstelle (Gesetz am §, Einzeldokument aus gespeicherter Info)

## Command Palette (`F2`), Hilfe (`?`, `F1`), Theme

- [ ] (T) Palette: Darstellung hell/dunkel/automatisch, Projekte, Markierungen, Hilfe, Beenden
      (+ neu: Watchlist, Fassung zum Stichtag, Judikatur, Zitat kopieren); tippen filtert
- [ ] (T) Hilfe-Overlay mit allen Tasten, scrollbar, Esc/q/? schließt
- [ ] (T) Theme hell/dunkel, `Strg+T` wechselt und merkt (Setting `theme`),
      `RIS_NAVIGATOR_THEME=dark|light|auto` > gespeichert > `COLORFGBG` > OSC 11 > dunkel
- [ ] (T) OSC-11-Erkennung im echten Terminal
- [ ] (T) Kontraste der Badge-/Markerfarben (Go-Test wie `tests/test_theme.py`)

## Quellen

- [ ] (T) Entscheidungen + shrinkwrap.legal-Zusammenfassung rechts (lädt asynchron, `s` ein/aus,
      „KI-generiert · ohne Gewähr“, Rechtssätze ohne Zusammenfassung)
- [ ] (T) Findok: Richtlinien als Sitzung (Rz-Cursor), BFG/UFS/BMF-GZ, Einzeldokumente aus
      Griffband/Markierungen wieder öffnbar
- [ ] (T) Regierungsvorlagen: Überblick + Dokumente per `n`/`p`, `r` → betroffene Gesetze
      (flexionstolerant) / BGBl
- [ ] (T) EU: Rechtsakte (konsolidiert, Artikel-Navigation), Verträge, EuGH/EuG/GA, Erwägungsgründe,
      `r` → Fassungen + EuGH-Rspr.
- [ ] (T) `r` Verweise: § → Judikatur; RV → Gesetze/BGBl; EU → Fassungen
- [ ] (T) Jev-Fallback-Status (verfügbar/aus + Grund) in Statuszeile/Overlay

## Neu (Brief Schritt 3/4)

- [ ] (N) Verweise eines § zeigen „geändert durch BGBl. I Nr. 110/2025 (in Kraft 01.01.2026)“,
      Sprung ins BGBl; Historie aller Fassungen aufklappbar
- [ ] (N) Fassung zum Stichtag (§/Gesetz), Kopfzeile „Fassung vom …“
- [ ] (N) Frühere/spätere Fassung eines § blättern, Diff (wortweise, rot/grün +
      durchgestrichen/unterstrichen)
- [ ] (N) Judikatur-Panel zum § (neueste zuerst, Öffnen, gecacht, lazy)
- [ ] (N) Watchlist: § / Gesetz beobachten, Start-Check asynchron, Badge, „Geändert seit letztem
      Besuch“ → Diff
- [ ] (N) Zitat in die Zwischenablage (OSC 52): `§ 879 ABGB idF BGBl I 2018/32`
