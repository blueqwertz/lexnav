# App-Icons: was gute Icons gemeinsam haben

Bezug: Schritt 1.2a. Ziel: minimalistisch, eigenständig, kein generisches „Dokument mit Zeilen“.

## Vorbilder und was sie richtig machen

| App | Motiv | Was man übernehmen kann |
|---|---|---|
| Things | ein Häkchen-Kästchen | **ein** Zeichen, das die Kernhandlung zeigt, nicht die Oberfläche |
| Bear | Bärenkopf als Silhouette | eine geschlossene Form, erkennbar nur am Umriss |
| iA Writer | Schriftzug auf Fläche | Mut zur Leere, Typografie statt Illustration |
| Raycast | geometrisches Zeichen, eine Farbe | starke Diagonale, wirkt schnell; ein Akzent auf dunkler Fläche |
| Linear | abstrakte Kreisform | Geometrie statt Bildchen, keine Details |
| Overcast | Kreisbögen | ein Symbol aus einer Strichstärke |
| Day One | Lesezeichen-Band | Gegenstand auf den einfachsten Umriss reduziert |

## Regeln daraus

1. **Eine Idee, eine Form.** Das Motiv besteht aus 1–2 Flächen. Kein Rahmen um das Motiv,
   keine Textzeilen, keine Kombination aus mehreren Gegenständen.
2. **Silhouette-Test:** Das Motiv einfarbig schwarz auf weiß muss noch erkennbar sein.
3. **Höchstens zwei Farben** plus Fläche. Farbe trägt Bedeutung (Akzent), nicht Dekoration.
4. **Größe:** Motiv nimmt etwa 45–60 % der Kachel ein, optisch (nicht geometrisch) zentriert.
5. **Eine Strichstärke / ein Radius** für alle Ecken des Motivs.
6. **Licht sparsam:** Fläche höchstens mit leichtem Verlauf (wenige Prozent Helligkeit),
   keine Glanzeffekte, keine 3D-Spielerei.
7. **16 px zählt:** Bei 16 px muss die Form noch ein eindeutiger Fleck sein. Was dort
   verschwindet, war Dekoration.
8. **Bedeutung aus der App, nicht aus dem Thema:** Nicht „Recht“ (Waage, §, Hammer – das haben
   alle), sondern was diese App anders macht: Tempo (`/`), Register/Griffband, Fassungen.

## Was an v1 falsch war

- Alle fünf Entwürfe zeigten eine Seite mit grauen Textzeilen → beliebig, typischer KI-Look.
- Zu viele Teile (Seite + Zeilen + Lupe + Markierung), bis zu vier Farben.
- Bei 16 px nur Brei.

## v2-Konzepte

| | Motiv | Bedeutung | Farben |
|---|---|---|---|
| 1 Schrägstrich | ein dicker `/` | die Taste, mit der jede Suche beginnt; Tempo | Bernstein auf Graphit |
| 3 Versetzt | zwei Balken, der untere verschoben | Fassungsvergleich: vorher/nachher | Tinte + Grün auf Papier |
| 4 Daumenregister | Buchblock mit halbrunden Griffmulden, eine davon farbig | Kodex/Griffband: aufschlagen, wo man hinwill | Papier + Bernstein auf Tinte |

Verworfen: 2 Lasche (las sich gerendert wie Tasse/Batterie), Lesezeichen-Band (zu nah an
Day One), § / Waage / Hammer (Regel 8).

## Bewertung nach dem Rendern (`vorschau.png`)

- **1 Schrägstrich – Empfehlung.** Besteht alle Regeln: eine Form, eine Akzentfarbe, Silhouette
  eindeutig, bei 16 px noch ein klarer gelber Strich. Erzählt die Kernidee (Tastatur, Tempo)
  und gehört zur App, nicht zum Thema „Recht“. Risiko: nah an Raycast (dunkle Fläche + ein
  Zeichen) → Farbe und Winkel eigenständig halten; Markencheck mit dem Namen (E1).
- **3 Versetzt:** ruhig und eigenständig, gute Silhouette. Bei 32 px noch lesbar, darunter
  zwei Striche. Helle Fläche verschwindet im hellen Dock etwas.
- **4 Daumenregister:** schönste Bedeutung (Kodex), aber bei 16 px nur ein helles Rechteck.
  Ginge mit vereinfachter Kleinvariante (nur Blatt + gelbe Mulde).

## v3: § + Tempo (`logo-v3-paragraph.svg`)

Entscheidung des Nutzers (20.11.2026): Das Logo soll sofort „Recht“ sagen, deshalb doch ein §
(Abweichung von Regel 8). Damit es nicht das übliche Schrift-§ ist, wird es geometrisch gebaut:

- drei gleich große Kreise (r 118) übereinander, Strichstärke 78, offene Enden gerade
  abgeschnitten; oben/unten je ein Bogen, Mitte ein Ring
- 14° kursiv gestellt → Bewegung/Tempo
- ein Schrägstrich (70°) schneidet den Ring → `/`, die Taste, mit der jede Suche beginnt
- einfarbig (Graphit auf Papier); Silhouette und 16 px getestet: bleibt als § lesbar

Offen: Der Schnitt ist im SVG noch eine Linie in Hintergrundfarbe. Für das endgültige Logo
in VectorCraft Konturen umwandeln und mit Pathfinder „Minus Front“ echt ausschneiden.
Danach Markencheck (§-Bildmarken im Rechtsbereich sind häufig).

## v4: breiter und „fetziger“ (`logo-v4.vectorcraft`, `logo-v4.svg`)

Rückmeldung zu v3: zu schmal, zu brav. Änderungen:

- Ellipsen statt Kreise (rx 180, ry 108) → breite Form, offene Innenräume
- Strich 88, 18° kursiv, Bögen enger gestapelt (Abstand 1,9 × ry)
- Schrägstrich bernsteinfarben (`#F2A93B`) im Schnitt → Akzent, `/` sofort sichtbar
- Kleine Größen (16/32 px) ohne Bernstein: der Strich wäre dort nur ein Pixelfleck

Eine Datei mit drei Artboards: **Logo** 1080², **Mobile Web** 390×844 (Kopfzeile, Hero,
Suchfeld mit `/`, Favicon 16/32, Touch-Icon), **App-Icon** 1024² (macOS-Raster, Kachel 824,
Radius 185, Graphit mit Papier-§).

Erzeugt mit `build_logo.py` (Form in `paragraph_mark.py`) → `logo-v4.svg`. Die
`.vectorcraft`-Datei ist daraus in VectorCraft importiert, Artboards nachträglich gesetzt.
Schrift „Inter“ fehlt auf dem Mac, VectorCraft ersetzt sie (Mobile-Web-Texte sind Platzhalter).
