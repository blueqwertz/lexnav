// Entwurf (LEX-60): fünf Anleitungen aus LAUNCH-PLAN 5.4. Sie beschreiben nur die Bedienung der App
// und die Eingaben aus der README („Quick Search“). Es stehen bewusst keine Rechtsaussagen darin.
// Fachliches Gegenlesen steht aus (LEX-21).
export interface HelpArticle {
  slug: string
  title: string
  summary: string
  steps: string[]
  /** Eingaben, die per Klick in die Schnellsuche übernommen werden. */
  examples: { query: string; label: string }[]
  note?: string
}

export const helpArticles: HelpArticle[] = [
  {
    slug: 'fassungen-vergleichen',
    title: 'Fassungen eines Paragraphen vergleichen',
    summary: 'So siehst du, wie ein § früher lautete, und stellst zwei Fassungen gegenüber.',
    steps: [
      'Öffne in der Schnellsuche die Bestimmung, zum Beispiel mit dem Beispiel unten.',
      'Tippe unten auf „Fassungen“. LexNav listet die im RIS vorhandenen Fassungen dieses Paragraphen auf.',
      'Wähle eine ältere Fassung. Sie öffnet sich im Reader.',
      'Wähle „Vergleich mit geltender“, um sie der geltenden Fassung gegenüberzustellen, oder „Diff zur vorigen Fassung“. „side-by-side ↔ Markup“ schaltet die Darstellung um.',
      'Mit „Zum Gesetz“ bzw. „Zurück zum § im Gesetz“ kehrst du zum Gesetzestext zurück.'
    ],
    examples: [{ query: '879 abgb', label: '§ 879 ABGB öffnen' }],
    note: 'Der Vergleich zeigt den Wortlaut laut RIS. Wann eine Fassung gilt, steht im Kopf der jeweiligen Fassung.'
  },
  {
    slug: 'randzahl-estr',
    title: 'Randzahl in den EStR finden',
    summary: 'So springst du direkt zu einer Randzahl der Einkommensteuerrichtlinien.',
    steps: [
      'Gib in der Schnellsuche „estr rz“ und die Randzahl ein, zum Beispiel mit dem Beispiel unten. „rz 102 estr“ funktioniert ebenso.',
      'LexNav öffnet die Richtlinie aus der Findok mit Inhaltsverzeichnis und setzt den Cursor auf die Randzahl.',
      'Mit „Im Dokument suchen“ findest du weitere Randzahlen, zum Beispiel „Rz 103“.',
      'Für die Lohnsteuerrichtlinien gilt dasselbe mit „lstr“.'
    ],
    examples: [{ query: 'estr rz 102', label: 'EStR Randzahl 102 öffnen' }]
  },
  {
    slug: 'judikatur-zu-norm',
    title: 'Judikatur zu einer Norm finden',
    summary: 'So findest du Rechtssätze und Entscheidungen, die sich auf einen Paragraphen beziehen.',
    steps: [
      'Gib „jud zu“, die Nummer und das Gesetz in die Schnellsuche ein, zum Beispiel mit dem Beispiel unten.',
      'LexNav zeigt Rechtssätze und Entscheidungen zur Norm, die neuesten zuerst.',
      'Alternativ öffnest du den Paragraphen und wählst im Kontextmenü (Rechtsklick) „Judikatur zum § …“.',
      'Öffne einen Treffer. Eine Geschäftszahl wie „4 Ob 8/25t“ kannst du später direkt in die Schnellsuche eingeben.'
    ],
    examples: [{ query: 'jud zu 879 abgb', label: 'Judikatur zu § 879 ABGB' }]
  },
  {
    slug: 'gesetzesaenderung',
    title: 'Was hat sich im Gesetz geändert? (BGBl → Regierungsvorlage)',
    summary: 'So gelangst du von einem Paragraphen zum ändernden Bundesgesetzblatt und zur Regierungsvorlage.',
    steps: [
      'Öffne den Paragraphen, zum Beispiel mit dem Beispiel unten.',
      'Tippe unten auf „Verweise“. Dort steht, durch welches BGBl der § geändert wurde.',
      'Öffne das BGBl. Eine Nummer kannst du auch direkt eingeben, etwa „bgbl i 87/2015“.',
      'Eine Regierungsvorlage des Parlaments öffnest du mit „rv“ und der Nummer oder dem Titel, etwa „rv 958 xxvii“. Dort stehen Gesetzestext und Erläuterungen.',
      'Von der Regierungsvorlage führen die Verweise zu den betroffenen Gesetzen und zum BGBl zurück.'
    ],
    examples: [
      { query: '1295 abgb', label: '§ 1295 ABGB öffnen' },
      { query: 'bgbl i 87/2015', label: 'BGBl. I Nr. 87/2015 öffnen' }
    ],
    note: 'Welche Verweise angezeigt werden, hängt von den Daten des RIS und des Parlaments ab.'
  },
  {
    slug: 'dsgvo-eugh',
    title: 'DSGVO-Artikel samt EuGH-Rechtsprechung',
    summary: 'So öffnest du einen DSGVO-Artikel und findest dazu Urteile des EuGH.',
    steps: [
      'Gib Artikel und Kurztitel ein, zum Beispiel mit dem Beispiel unten. „dsgvo art 17“ geht ebenso.',
      'LexNav öffnet den Artikel in der neuesten konsolidierten Fassung aus EUR-Lex.',
      'Tippe unten auf „Verweise“, um die Rechtsprechung des EuGH zu diesem Rechtsakt zu sehen.',
      'Ein Urteil kannst du auch direkt aufrufen, etwa „C-311/18“.',
      'Eine Titelsuche startest du mit „eugh“ und einem Stichwort, etwa „eugh schrems“.'
    ],
    examples: [
      { query: 'art 6 dsgvo', label: 'Artikel 6 der DSGVO öffnen' },
      { query: 'C-311/18', label: 'Urteil C-311/18 öffnen' }
    ]
  }
]
