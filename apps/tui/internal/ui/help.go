package ui

// HelpText is the `?` overlay ("# " lines are section titles).
const HelpText = `# Quick Search   /  oder  Strg+K     Enter sucht · ↑↓ Verlauf
 RIS      533 abgb · § 1295 ff ABGB · art 7 b-vg · abgb
          4 Ob 8/25t · Ra 2020/01/0001 · G 123/2020 · RS0014510
          ECLI:AT:… · bgbl i 87/2015 · jud zu 879 abgb
 RV       rv 958 xxvii · 958 d.B. 27. GP · rv erbrechts-änderung
 Findok   estr rz 102 · lstr · RV/3100783/2020 (BFG)
          findok liebhaberei · bfg vermietung
 EU       art 6 dsgvo · dsa · ai act · aeuv 267 · art 47 grc
          vo 2016/679 · rl 2019/1937 · beschluss 2020/1234
          C-311/18 · sa C-311/18 · T-604/18 · ECLI:EU:C:2020:559
          32016R0679 · COM(2020) 825 · erwg 26 dsgvo · eu <Stichwort>
 sonst    Jev (TypeSafe) wählt Art/Gesetz/§ aus, falls TYPESAFE_API_KEY
          gesetzt ist – sicher: öffnen, unsicher: Vorschläge, sonst Volltext

# Lesen
 Leertaste Bild↓  Seite vor     Shift+Leertaste Bild↑  zurück
 n / p            nächster / voriger § · Artikel · Abschnitt
                  (während einer Strg+F-Suche: nächster / voriger Treffer)
 g / G            Anfang / Ende
 j k h l Pfeile   Cursor        w / b  Wort vor / zurück
 o                im Browser öffnen (über SSH: Link kopieren)
 r                Verweise: § → geändert durch BGBl + Judikatur,
                  RV → betroffene Gesetze + BGBl, EU → Fassungen
 Strg+G           Sprung zu §: 1295 · § 5a · Art. 7 · Überschrift
 Strg+F           Suchleiste: ganzes Dokument (Gesetz, Entscheidung, BGBl,
                  RV, Findok, EU …): § · Art. · Rz · Rn · Überschrift · Text;
                  Enter springt zum nächsten Treffer nach dem Cursor,
                  n ↓ Enter / p ↑ Shift+Enter nächster / voriger Treffer,
                  Zähler 3/17, Esc beendet (Cursor bleibt beim Treffer)
 Strg+B           Inhaltsverzeichnis ein/aus

# Split-Ansicht
 t                zwei Dokumente nebeneinander ein/aus (beide zuerst am selben
                  Ort, danach unabhängig: Dokument, Cursor, Suche, Fassungen …)
 Tab              andere Seite (oder Mausklick in die Seite); die aktive Seite
                  hat die hervorgehobene Titelzeile, Kopfzeile zeigt sie
                  / Strg+F r f n/p … wirken auf die aktive Seite
                  ohne Griffband/Zusammenfassung; je Seite eigenes
                  Inhaltsverzeichnis, wenn der Text daneben ≥ 60 Spalten
                  behält (ab ~175 Spalten), sonst ausgeblendet (Strg+B);
                  Vergleich side-by-side → Markup (zu schmal);
                  t schließt: die aktive Seite bleibt, alles wie vorher;
                  Esc ebenso, wenn es sonst nichts zu tun hat (keine
                  Auswahl/Treffer-Markierung, keine Fassung, kein Overlay);
                  der Split wird beim Neustart wiederhergestellt

# Fassungen · Judikatur · Watchlist
 r                beim §: „geändert durch BGBl …“ (→ BGBl → RV),
                  „Fassungen dieses §“ aufklappen
 f                Fassungen dieses §: Enter öffnet, c Vergleich mit der
                  geltenden Fassung, d Diff zur vorigen
 c                in einer Fassung: Fassungsvergleich mit der geltenden
                  (nochmal c: zurück zur Fassung; geltende: nichts zu vergleichen)
 s                im Vergleich / Diff: side-by-side ↔ Markup (gemerkt)
                  side-by-side: links ältere, rechts neuere Fassung,
                  Absätze nebeneinander, entfernt rot, neu grün;
                  < 100 Spalten automatisch Markup (ein Text, rot/grün)
                  Strg+F sucht in beiden Fassungen, Cursor/Auswahl rechts
 d                Diff des § zur vorigen Fassung (was die letzte Novelle änderte)
 < >              in Fassung / Vergleich / Diff: ältere / neuere Fassung
 Esc              zurück zum § im Gesetz
 D                Fassung zum Stichtag (ganzes Gesetz, am selben §)
 J                Judikatur zum § (OGH, VwGH, VfGH, BVwG), neueste zuerst
 W                § beobachten ein/aus (F2: ganzes Gesetz)
 Strg+W           Watchlist: geändert seit letztem Besuch → Diff
 y                Zitat kopieren: § 879 ABGB idF BGBl I 2018/32

# Markieren
 v                Auswahl starten/beenden (oder Maus ziehen)
 1 2 3 4          färben: gelb grün blau rosa
                  (ohne Auswahl: ganzer Absatz)
 x                Markierung unter dem Cursor entfernen
 c                Auswahl kopieren (OSC 52) – in einer Fassung: v … c
 m                alle Markierungen (Entf löscht)

# Projekte / Griffband
 Strg+P           Projekt wählen / anlegen (Entf 2×: löschen)
 +                aktuelles Gesetz / Dokument ins Projekt
 Alt+1 … Alt+9    Register öffnen (Griffband: Entf entfernt)

# Sonst
 Tab              Fokus: Griffband → Inhalt → Text (Split: andere Seite)
 s                Zusammenfassung ein/aus (Entscheidungen)
                  (im Vergleich: side-by-side ↔ Markup)
 Strg+T           hell ↔ dunkel   F2  Befehle (Theme …)
 ?  F1            diese Hilfe        q  Beenden

# Overlays   Esc schließt immer · ↑↓ Bild↑↓ wählen
          Enter öffnet · tippen filtert
`
