"""Offline catalogue of laws for the AI fallback: abbreviation, title, area, topic keywords.

Used to pre-filter the options of Jev's 'which law?' Choice (max. 255 options) from what the
user typed. Keywords are the words people use for the topic ('Mietrecht', 'Kündigung',
'Gewährleistung'), not the official wording. Abbreviations are resolved to RIS laws later by
the normal resolver (shrinkwrap / RIS), so they only have to be the usual ones.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from . import eurlex
from .query import RICHTLINIEN


@dataclass(frozen=True)
class LawInfo:
    key: str               # option key sent to Jev, e.g. "ABGB", "DSGVO", "EStR 2000"
    title: str
    area: str              # Rechtsgebiet (for the hierarchical fallback)
    keywords: str = ""
    source: str = "ris"    # ris | eu | findok

    def description(self) -> dict:
        d = {"titel": self.title, "rechtsgebiet": self.area}
        if self.keywords:
            d["themen"] = self.keywords
        if self.source != "ris":
            d["quelle"] = {"eu": "EU-Recht (EUR-Lex)", "findok": "BMF-Richtlinie (Findok)"}[self.source]
        return d


AREAS = {
    "zivil": "Zivilrecht (Personen, Verträge, Schadenersatz, Familie, Erbrecht, Wohnen, Konsumenten)",
    "unternehmen": "Unternehmens- und Gesellschaftsrecht, Wettbewerb, Insolvenz, Kapitalmarkt, IP",
    "verfahren": "Zivilverfahren, Exekution, Gerichtsorganisation, Kosten, Berufsrecht",
    "straf": "Strafrecht, Strafverfahren, Verwaltungsstrafrecht",
    "verfassung": "Verfassung, Grundrechte, Verwaltungsverfahren, Verwaltungsgerichte",
    "verwaltung": "Besonderes Verwaltungsrecht: Gewerbe, Verkehr, Fremdenrecht, Umwelt, Bau, Daten",
    "arbeit": "Arbeitsrecht und Sozialversicherung",
    "steuer": "Steuern und Abgaben (Gesetze und BMF-Richtlinien)",
    "eu": "EU-Recht: Verträge, Verordnungen, Richtlinien",
}

_AT = [
    # Zivilrecht
    ("ABGB", "Allgemeines bürgerliches Gesetzbuch", "zivil",
     "Vertrag Kaufvertrag Schadenersatz Haftung Gewährleistung Irrtum Wucher Sittenwidrigkeit Eigentum "
     "Besitz Ersitzung Servitut Erbrecht Testament Pflichtteil Verlassenschaft Ehe Unterhalt Obsorge "
     "Kinder Schenkung Darlehen Bürgschaft Miete Bestand Verjährung Laesio enormis Nachbarrecht"),
    ("KSchG", "Konsumentenschutzgesetz", "zivil",
     "Verbraucher Konsument Rücktritt Haustürgeschäft Klauseln Kostenvoranschlag Unternehmer"),
    ("VGG", "Verbrauchergewährleistungsgesetz", "zivil",
     "Gewährleistung Verbraucher Mangel digitale Leistungen Waren Aktualisierung Kauf"),
    ("FAGG", "Fern- und Auswärtsgeschäfte-Gesetz", "zivil",
     "Online-Kauf Fernabsatz Widerruf Rücktrittsrecht 14 Tage Webshop Informationspflichten"),
    ("MRG", "Mietrechtsgesetz", "zivil",
     "Mietrecht Miete Mieter Vermieter Kündigung Kündigungsschutz Mietzins Richtwert Befristung "
     "Wohnung Hauptmiete Untermiete Eintrittsrecht Ablöse Betriebskosten"),
    ("WEG 2002", "Wohnungseigentumsgesetz 2002", "zivil",
     "Wohnungseigentum Eigentümergemeinschaft Hausverwaltung Rücklage Beschluss Nutzwert"),
    ("WGG", "Wohnungsgemeinnützigkeitsgesetz", "zivil", "Genossenschaft gemeinnützige Wohnung"),
    ("EheG", "Ehegesetz", "zivil", "Scheidung Ehescheidung Aufteilung Ehewohnung nachehelicher Unterhalt"),
    ("EPG", "Eingetragene Partnerschaft-Gesetz", "zivil", "eingetragene Partnerschaft"),
    ("ECG", "E-Commerce-Gesetz", "zivil", "Diensteanbieter Haftung Provider Impressum"),
    ("PHG", "Produkthaftungsgesetz", "zivil", "Produkthaftung fehlerhaftes Produkt Hersteller Importeur"),
    ("EKHG", "Eisenbahn- und Kraftfahrzeughaftpflichtgesetz", "zivil",
     "Verkehrsunfall Autounfall Halterhaftung Gefährdungshaftung Kfz"),
    ("AHG", "Amtshaftungsgesetz", "zivil", "Amtshaftung Behörde Schaden Organ"),
    ("VersVG", "Versicherungsvertragsgesetz", "zivil", "Versicherung Polizze Obliegenheit Prämie"),
    ("UrhG", "Urheberrechtsgesetz", "unternehmen", "Urheberrecht Werk Lizenz Fotos Musik Software"),
    ("MSchG", "Markenschutzgesetz", "unternehmen", "Marke Markenrecht Verwechslung"),
    ("PatG", "Patentgesetz", "unternehmen", "Patent Erfindung"),
    ("UWG", "Bundesgesetz gegen den unlauteren Wettbewerb", "unternehmen",
     "unlauterer Wettbewerb irreführende Werbung aggressive Geschäftspraktik Mitbewerber"),
    ("KartG 2005", "Kartellgesetz 2005", "unternehmen", "Kartell Marktmissbrauch Zusammenschluss Fusion"),
    ("UGB", "Unternehmensgesetzbuch", "unternehmen",
     "Unternehmer Firmenbuch Prokura Handelsgeschäft OG KG Rechnungslegung Bilanz Jahresabschluss"),
    ("GmbHG", "GmbH-Gesetz", "unternehmen",
     "GmbH Geschäftsführer Gesellschafter Stammeinlage Generalversammlung Haftung Geschäftsführer"),
    ("AktG", "Aktiengesetz", "unternehmen", "Aktiengesellschaft Vorstand Aufsichtsrat Hauptversammlung Aktie"),
    ("FlexKapGG", "Flexible Kapitalgesellschafts-Gesetz", "unternehmen", "FlexCo flexible Kapitalgesellschaft"),
    ("PSG", "Privatstiftungsgesetz", "unternehmen", "Privatstiftung Stiftung Begünstigter"),
    ("VerG", "Vereinsgesetz 2002", "unternehmen", "Verein Vereinsvorstand Statuten"),
    ("IO", "Insolvenzordnung", "unternehmen",
     "Insolvenz Konkurs Sanierungsverfahren Anfechtung Insolvenzverwalter Zahlungsunfähigkeit"),
    ("BWG", "Bankwesengesetz", "unternehmen", "Bank Kreditinstitut Bankgeheimnis Konzession"),
    ("WAG 2018", "Wertpapieraufsichtsgesetz 2018", "unternehmen", "Wertpapier Anlageberatung"),
    ("ZaDiG 2018", "Zahlungsdienstegesetz 2018", "unternehmen", "Zahlungsdienst Überweisung Karte"),
    ("GewO 1994", "Gewerbeordnung 1994", "verwaltung",
     "Gewerbe Gewerbeberechtigung Betriebsanlage Befähigungsnachweis reglementiertes Gewerbe"),
    # Verfahren
    ("ZPO", "Zivilprozessordnung", "verfahren",
     "Klage Zivilprozess Berufung Revision Rekurs Beweis Zeuge Kosten Prozesskosten Wiederaufnahme Säumnis"),
    ("JN", "Jurisdiktionsnorm", "verfahren", "Zuständigkeit Gerichtsstand sachlich örtlich"),
    ("EO", "Exekutionsordnung", "verfahren", "Exekution Pfändung Zwangsversteigerung einstweilige Verfügung"),
    ("AußStrG", "Außerstreitgesetz", "verfahren", "Außerstreitverfahren Verlassenschaftsverfahren Pflegschaft"),
    ("RATG", "Rechtsanwaltstarifgesetz", "verfahren", "Anwaltskosten Tarif"),
    ("GGG", "Gerichtsgebührengesetz", "verfahren", "Gerichtsgebühren Pauschalgebühr"),
    ("RAO", "Rechtsanwaltsordnung", "verfahren", "Rechtsanwalt Standesrecht Verschwiegenheit"),
    ("NO", "Notariatsordnung", "verfahren", "Notar Notariatsakt"),
    ("GBG", "Grundbuchsgesetz 1955", "verfahren", "Grundbuch Einverleibung Vormerkung"),
    # Strafrecht
    ("StGB", "Strafgesetzbuch", "straf",
     "Strafrecht Notwehr Diebstahl Betrug Körperverletzung Mord Totschlag Untreue Nötigung Drohung "
     "Verleumdung Beleidigung Sachbeschädigung Raub Korruption Bestechung Amtsmissbrauch Rücktritt Versuch"),
    ("StPO", "Strafprozeßordnung 1975", "straf",
     "Strafverfahren Ermittlungsverfahren Beschuldigter Untersuchungshaft Diversion Anklage Hausdurchsuchung"),
    ("SMG", "Suchtmittelgesetz", "straf", "Drogen Suchtgift Cannabis"),
    ("JGG", "Jugendgerichtsgesetz 1988", "straf", "Jugendliche Jugendstrafrecht"),
    ("FinStrG", "Finanzstrafgesetz", "straf", "Steuerhinterziehung Finanzvergehen Selbstanzeige"),
    ("VStG", "Verwaltungsstrafgesetz 1991", "straf", "Verwaltungsstrafe Strafverfügung Organmandat"),
    ("VbVG", "Verbandsverantwortlichkeitsgesetz", "straf", "Unternehmensstrafrecht Verband"),
    # Verfassung / Verwaltung
    ("B-VG", "Bundes-Verfassungsgesetz", "verfassung",
     "Verfassung Gleichheitssatz Gleichheit Kompetenzen Bundesländer Verfassungsgerichtshof Gesetzesprüfung "
     "Rechtsstaat Legalitätsprinzip Bundespräsident Nationalrat"),
    ("StGG", "Staatsgrundgesetz über die allgemeinen Rechte der Staatsbürger", "verfassung",
     "Grundrechte Eigentumsfreiheit Erwerbsfreiheit Meinungsfreiheit Versammlungsfreiheit"),
    ("EMRK", "Europäische Menschenrechtskonvention", "verfassung",
     "Menschenrechte faires Verfahren Privatleben Folterverbot Meinungsfreiheit Art 8 Art 6"),
    ("AVG", "Allgemeines Verwaltungsverfahrensgesetz 1991", "verfassung",
     "Verwaltungsverfahren Bescheid Parteiengehör Akteneinsicht Wiedereinsetzung Zustellung Behörde"),
    ("VwGVG", "Verwaltungsgerichtsverfahrensgesetz", "verfassung",
     "Bescheidbeschwerde Verwaltungsgericht Säumnisbeschwerde"),
    ("VwGG", "Verwaltungsgerichtshofgesetz 1985", "verfassung", "Revision VwGH außerordentliche Revision"),
    ("VfGG", "Verfassungsgerichtshofgesetz 1953", "verfassung", "Beschwerde VfGH Individualantrag"),
    ("ZustG", "Zustellgesetz", "verfassung", "Zustellung Hinterlegung RSa RSb"),
    ("AuskunftspflichtG", "Auskunftspflichtgesetz", "verfassung", "Auskunft Behörde Informationsfreiheit"),
    ("DSG", "Datenschutzgesetz", "verwaltung",
     "Datenschutz Datenschutzbehörde Bildverarbeitung Videoüberwachung personenbezogene Daten Österreich"),
    ("StVO 1960", "Straßenverkehrsordnung 1960", "verwaltung",
     "Straßenverkehr Vorrang Geschwindigkeit Alkohol Parken Radfahrer Fußgänger"),
    ("KFG 1967", "Kraftfahrgesetz 1967", "verwaltung", "Zulassung Kennzeichen Lenkerauskunft Pickerl"),
    ("FSG", "Führerscheingesetz", "verwaltung", "Führerschein Lenkberechtigung Entzug"),
    ("AsylG 2005", "Asylgesetz 2005", "verwaltung", "Asyl subsidiärer Schutz Flüchtling"),
    ("FPG", "Fremdenpolizeigesetz 2005", "verwaltung", "Abschiebung Rückkehrentscheidung Schubhaft"),
    ("NAG", "Niederlassungs- und Aufenthaltsgesetz", "verwaltung", "Aufenthaltstitel Rot-Weiß-Rot-Karte"),
    ("StbG", "Staatsbürgerschaftsgesetz 1985", "verwaltung", "Staatsbürgerschaft Einbürgerung"),
    ("WaffG", "Waffengesetz 1996", "verwaltung", "Waffe Waffenpass Waffenverbot"),
    ("UVP-G 2000", "Umweltverträglichkeitsprüfungsgesetz 2000", "verwaltung", "UVP Umweltverträglichkeit"),
    ("TKG 2021", "Telekommunikationsgesetz 2021", "verwaltung", "Telekommunikation Cookies Spam Werbeanruf"),
    ("BVergG 2018", "Bundesvergabegesetz 2018", "verwaltung", "Vergabe Ausschreibung Auftragsvergabe"),
    ("EpiG", "Epidemiegesetz 1950", "verwaltung", "Epidemie Absonderung Quarantäne"),
    ("ElWOG 2010", "Elektrizitätswirtschafts- und -organisationsgesetz 2010", "verwaltung", "Strom Netz Energie"),
    # Arbeit / Soziales
    ("AngG", "Angestelltengesetz", "arbeit",
     "Angestellte Kündigungsfrist Entlassung Konkurrenzklausel Dienstverhinderung Entgeltfortzahlung"),
    ("ArbVG", "Arbeitsverfassungsgesetz", "arbeit",
     "Betriebsrat Betriebsvereinbarung Kündigungsanfechtung Sozialwidrigkeit Kollektivvertrag"),
    ("AZG", "Arbeitszeitgesetz", "arbeit", "Arbeitszeit Überstunden Höchstarbeitszeit"),
    ("ARG", "Arbeitsruhegesetz", "arbeit", "Wochenendruhe Feiertag Ruhezeit"),
    ("UrlG", "Urlaubsgesetz", "arbeit", "Urlaub Urlaubsanspruch Urlaubsersatzleistung"),
    ("EFZG", "Entgeltfortzahlungsgesetz", "arbeit", "Krankenstand Entgeltfortzahlung Arbeiter"),
    ("BMSVG", "Betriebliches Mitarbeiter- und Selbständigenvorsorgegesetz", "arbeit", "Abfertigung neu"),
    ("Mutterschutzgesetz", "Mutterschutzgesetz 1979 (MSchG)", "arbeit", "Mutterschutz Karenz Schwangerschaft"),
    ("VKG", "Väter-Karenzgesetz", "arbeit", "Väterkarenz Papamonat"),
    ("GlBG", "Gleichbehandlungsgesetz", "arbeit", "Diskriminierung Gleichbehandlung Belästigung Arbeit"),
    ("AÜG", "Arbeitskräfteüberlassungsgesetz", "arbeit", "Leiharbeit Arbeitskräfteüberlassung"),
    ("LSD-BG", "Lohn- und Sozialdumping-Bekämpfungsgesetz", "arbeit", "Unterentlohnung Entsendung"),
    ("ASVG", "Allgemeines Sozialversicherungsgesetz", "arbeit",
     "Sozialversicherung Pension Krankenversicherung Unfallversicherung Dienstnehmer Versicherungspflicht"),
    ("GSVG", "Gewerbliches Sozialversicherungsgesetz", "arbeit", "Selbständige Sozialversicherung SVS"),
    ("AlVG", "Arbeitslosenversicherungsgesetz 1977", "arbeit", "Arbeitslosengeld Notstandshilfe AMS"),
    ("ASGG", "Arbeits- und Sozialgerichtsgesetz", "arbeit", "Arbeitsgericht Sozialgericht"),
    ("KBGG", "Kinderbetreuungsgeldgesetz", "arbeit", "Kinderbetreuungsgeld"),
    # Steuern
    ("EStG 1988", "Einkommensteuergesetz 1988", "steuer",
     "Einkommensteuer Lohnsteuer Werbungskosten Betriebsausgaben Liebhaberei Vermietung Pendlerpauschale "
     "Sachbezug Abschreibung AfA Sonderausgaben außergewöhnliche Belastung Immobilienertragsteuer"),
    ("KStG 1988", "Körperschaftsteuergesetz 1988", "steuer", "Körperschaftsteuer Gruppenbesteuerung"),
    ("UStG 1994", "Umsatzsteuergesetz 1994", "steuer",
     "Umsatzsteuer Mehrwertsteuer Vorsteuer Kleinunternehmer Reverse Charge Rechnung"),
    ("BAO", "Bundesabgabenordnung", "steuer",
     "Abgabenverfahren Bescheidbeschwerde Finanzamt Verjährung Abgaben Wiederaufnahme Nachsicht"),
    ("GrEStG 1987", "Grunderwerbsteuergesetz 1987", "steuer", "Grunderwerbsteuer Immobilienkauf"),
    ("GebG", "Gebührengesetz 1957", "steuer", "Gebühren Rechtsgeschäftsgebühr Mietvertrag Gebühr"),
    ("UmgrStG", "Umgründungssteuergesetz", "steuer", "Umgründung Verschmelzung Einbringung"),
    ("FLAG", "Familienlastenausgleichsgesetz 1967", "steuer", "Familienbeihilfe"),
    ("NoVAG 1991", "Normverbrauchsabgabegesetz", "steuer", "NoVA Auto Import"),
    ("KommStG 1993", "Kommunalsteuergesetz 1993", "steuer", "Kommunalsteuer"),
    ("BewG 1955", "Bewertungsgesetz 1955", "steuer", "Einheitswert Bewertung"),
]

_FINDOK_TITLES = {
    "EStR": "Einkommensteuerrichtlinien 2000", "LStR": "Lohnsteuerrichtlinien 2002",
    "KStR": "Körperschaftsteuerrichtlinien 2013", "UStR": "Umsatzsteuerrichtlinien 2000",
    "LRL": "Liebhabereirichtlinien 2012", "UmgrStR": "Umgründungssteuerrichtlinien 2002",
    "VPR": "Verrechnungspreisrichtlinien 2021", "InvFR": "Investmentfondsrichtlinien 2018",
    "GebR": "Gebührenrichtlinien", "StiftR": "Stiftungsrichtlinien 2009",
    "GrEStR": "Grunderwerbsteuerrichtlinien", "KR": "Körperschaftsteuer-Richtlinien (KR)",
    "BAO-RL": "Richtlinien zur Bundesabgabenordnung", "RAE": "Richtlinien für die Abgabenerhebung",
    "DBA-RL": "Doppelbesteuerungsabkommen-Richtlinien",
}


# topic words for the most used EU acts (the short-title table only has names)
EU_TOPICS = {
    "DSGVO": "Datenschutz personenbezogene Daten Datenverarbeitung Einwilligung Auskunftsrecht Löschung "
             "Recht auf Vergessenwerden Verantwortlicher Auftragsverarbeiter Datenschutzverletzung Bußgeld",
    "DSA": "Plattformen Online-Plattform Hosting Inhalte Moderation illegale Inhalte Melden",
    "DMA": "Gatekeeper digitale Märkte Plattformen Wettbewerb",
    "KI-VO": "künstliche Intelligenz KI Hochrisiko-KI verbotene Praktiken KI-System",
    "NIS-2-RL": "Cybersicherheit Netz- und Informationssysteme Meldepflicht Sicherheitsvorfall",
    "Whistleblower-RL": "Hinweisgeber Whistleblower Hinweisgeberschutz Meldekanal",
    "Fluggastrechte-VO": "Flugverspätung Annullierung Ausgleichszahlung Flug Verspätung Entschädigung",
    "EuGVVO": "internationale Zuständigkeit Anerkennung Vollstreckung Gerichtsstand EU",
    "Rom I-VO": "anwendbares Recht Vertrag Rechtswahl international",
    "Rom II-VO": "anwendbares Recht Delikt Schadenersatz international",
    "MwStSystRL": "Mehrwertsteuer Umsatzsteuer EU Vorsteuerabzug Leistungsort",
    "VRRL": "Verbraucherrechte Fernabsatz Widerruf Informationspflichten EU",
    "WKRL": "Warenkauf Gewährleistung Verbraucher EU",
    "MiCAR": "Kryptowerte Krypto Bitcoin Token Stablecoin",
    "UZK": "Zoll Einfuhr Ausfuhr",
    "Nitrat-RL": "Nitrat Düngung Landwirtschaft Gewässerschutz Aktionsprogramm",
    "UVP-RL": "Umweltverträglichkeitsprüfung UVP Projekt Genehmigung Öffentlichkeitsbeteiligung",
    "FFH-RL": "Natura 2000 Schutzgebiet Lebensraum Artenschutz Verträglichkeitsprüfung",
    "WRRL": "Gewässer Wasserqualität Verschlechterungsverbot Bewirtschaftungsplan",
    "IE-RL": "Industrieanlage Emissionen Genehmigung beste verfügbare Techniken",
}


def _build() -> list[LawInfo]:
    out = [LawInfo(k, t, a, kw) for k, t, a, kw in _AT]
    seen = {x.key.lower() for x in out}
    for t, (_, title, _) in eurlex.TREATIES.items():
        out.append(LawInfo(t, title, "eu", "Unionsrecht Grundfreiheiten Vorabentscheidung", "eu"))
    for celex, label, keys in eurlex._SHORT:
        if label.lower() in seen:
            continue
        seen.add(label.lower())
        out.append(LawInfo(label, f"{eurlex.doc_type_name(celex)} {eurlex.label_for(celex)}"
                           if eurlex.label_for(celex) != label else eurlex.doc_type_name(celex),
                           "eu", (EU_TOPICS.get(label, "") + " " + keys.replace("-", " ")).strip(), "eu"))
    for abk in sorted(set(RICHTLINIEN.values())):
        out.append(LawInfo(abk, _FINDOK_TITLES.get(abk, f"{abk} (BMF-Richtlinie)"), "steuer",
                           "Richtlinie BMF Randzahl Rz Verwaltungspraxis", "findok"))
    return out


CATALOG: list[LawInfo] = _build()
BY_KEY = {x.key: x for x in CATALOG}


# ---------------------------------------------------------------------- pre-filter
def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c)).replace("ß", "ss")
    return s


def tokens(s: str) -> list[str]:
    return [t for t in re.findall(r"[a-z0-9]+", fold(s)) if len(t) >= 2]


def _stem(t: str) -> str:
    return t[:6] if len(t) > 6 else t


def score(info: LawInfo, words: list[str]) -> float:
    if not words:
        return 0.0
    key = fold(info.key).replace(" ", "")
    title = tokens(info.title)
    kw = tokens(info.keywords)
    stems = {_stem(t) for t in title + kw}
    s = 0.0
    for w in words:
        if w == key or w == key.replace("-", ""):
            s += 5
        elif w in kw or w in title:
            s += 2
        elif len(w) >= 5 and _stem(w) in stems:
            s += 1.5
        elif len(w) >= 6 and any(w in t or t in w for t in title + kw if len(t) >= 6):
            s += 1
    return s


def candidates(text: str, extra: list[LawInfo] | None = None, context_keys: list[str] | None = None,
               limit: int = 60, min_default: int = 30) -> list[LawInfo]:
    """Best matching laws for the input; context laws (open document, Griffband, recent searches)
    are always included; when nothing matches, the most common laws fill up the list so the
    model can still use what it knows ('Notwehr' -> StGB)."""
    pool = list(CATALOG) + [x for x in (extra or []) if x.key not in BY_KEY]
    words = tokens(text)
    ranked = sorted(((score(x, words), i, x) for i, x in enumerate(pool)), key=lambda t: (-t[0], t[1]))
    out: list[LawInfo] = []
    keys: set[str] = set()

    def add(x: LawInfo) -> None:
        if x.key not in keys and len(out) < 255:
            keys.add(x.key)
            out.append(x)

    for k in context_keys or []:
        x = next((p for p in pool if p.key.lower() == k.lower()), None)
        add(x or LawInfo(k, k, "kontext"))
    for sc, _, x in ranked:
        if sc <= 0 or len(out) >= limit:
            break
        add(x)
    if len(out) < min_default:
        for _, _, x in sorted(((0, i, x) for i, x in enumerate(pool)), key=lambda t: t[1]):
            if len(out) >= min_default:
                break
            add(x)
    return out
