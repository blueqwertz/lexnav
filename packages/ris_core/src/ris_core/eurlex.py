"""EU law via the Publications Office: Cellar SPARQL (metadata, search) + Cellar/EUR-Lex (text).

Everything that turns user input into a CELEX number is deterministic and offline:

  vo 2016/679 · rl 95/46/eg · beschluss 2020/1234 · empfehlung 2003/361 · dsgvo · art 6 dsgvo
  aeuv 267 · art 47 grc · C-311/18 · T-604/18 · sa C-311/18 · ECLI:EU:C:2020:559
  CELEX 32016R0679 · 02016R0679-20160504 · COM(2020) 825

Network:
  SPARQL  https://publications.europa.eu/webapi/rdf/sparql   (open, no login)
  text    https://publications.europa.eu/resource/celex/{CELEX} with Accept-Language: deu
          (content negotiation on Cellar); fallback EUR-Lex legal-content/DE/TXT/HTML
          (often behind a bot challenge for scripts, hence second choice)
"""

from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser

import httpx

from .models import Block, Hit, Kind
from .net import SourceUnavailable
from .useragent import USER_AGENT

SPARQL = "https://publications.europa.eu/webapi/rdf/sparql"
CELLAR = "https://publications.europa.eu/resource/celex/"
EURLEX = "https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:"
EURLEX_WEB = "https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:"
LANG = "http://publications.europa.eu/resource/authority/language/"
HEADERS = {"User-Agent": USER_AGENT}
PREFIX = "PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>\n"


class EurLexError(RuntimeError):
    pass


# ====================================================================== names (offline)
# Treaties are stored on Cellar one work per article: 12016E267 = Art 267 AEUV.
TREATIES = {
    "EUV": ("12016M", "Vertrag über die Europäische Union", 55),
    "AEUV": ("12016E", "Vertrag über die Arbeitsweise der Europäischen Union", 358),
    "GRC": ("12016P", "Charta der Grundrechte der Europäischen Union", 54),
}
TREATY_ALIASES = {"euv": "EUV", "eu-v": "EUV", "teu": "EUV", "eu-vertrag": "EUV",
                  "aeuv": "AEUV", "tfeu": "AEUV", "aeu-v": "AEUV", "aeu": "AEUV",
                  "grc": "GRC", "grch": "GRC", "charta": "GRC", "grundrechtecharta": "GRC",
                  "eu-grundrechtecharta": "GRC", "cfr": "GRC"}

# short title -> (CELEX, label). Keys are normalised with _nkey().
_SHORT = [
    ("32016R0679", "DSGVO", "dsgvo gdpr ds-gvo datenschutz-grundverordnung"),
    ("32022R2065", "DSA", "dsa digital-services-act gdd"),
    ("32022R1925", "DMA", "dma digital-markets-act"),
    ("32024R1689", "KI-VO", "ki-vo kivo ai-act aiact ki-verordnung aia"),
    ("32022L2555", "NIS-2-RL", "nis2 nis-2 nis2-rl nis-2-rl"),
    ("32023R1114", "MiCAR", "mica micar mica-vo"),
    ("32022R2554", "DORA", "dora"),
    ("32023R2854", "Data Act", "data-act dataact datenverordnung"),
    ("32022R0868", "DGA", "dga data-governance-act daten-governance-rechtsakt"),
    ("32014R0910", "eIDAS-VO", "eidas eidas-vo"),
    ("32024R2847", "CRA", "cra cyber-resilience-act"),
    ("32012R1215", "EuGVVO", "eugvvo brüssel-ia brüssel-1a brussels-ia brüssel-i-a"),
    ("32008R0593", "Rom I-VO", "rom-i rom-1 rom-i-vo rom1"),
    ("32007R0864", "Rom II-VO", "rom-ii rom-2 rom-ii-vo rom2"),
    ("32010R1259", "Rom III-VO", "rom-iii rom-3 rom-iii-vo"),
    ("32012R0650", "EuErbVO", "euerbvo eu-erbvo"),
    ("32015R0848", "EuInsVO", "euinsvo eu-insvo"),
    ("32019R1111", "Brüssel IIb-VO", "brüssel-iib brüssel-2b eheguvo"),
    ("32009R0004", "EuUntVO", "euuntvo eu-untvo unterhalts-vo"),
    ("32006R1896", "EuMahnVO", "eumahnvo"),
    ("32007R0861", "EuGFVO", "eugfvo small-claims"),
    ("32020R1784", "EuZVO", "euzvo"),
    ("32020R1783", "EuBVO", "eubvo eubewvo"),
    ("32011L0083", "VRRL", "vrrl verbraucherrechte-rl verbraucherrechterichtlinie"),
    ("32019L0771", "WKRL", "wkrl warenkauf-rl warenkaufrichtlinie"),
    ("32019L0770", "DIRL", "dirl digitale-inhalte-rl"),
    ("31993L0013", "Klausel-RL", "klausel-rl klauselrichtlinie"),
    ("32005L0029", "UGP-RL", "ugp-rl ugprl utp-rl"),
    ("31985L0374", "ProdHaftRL", "produkthaftungs-rl prodhaftrl produkthaftungsrichtlinie"),
    ("32024L2853", "ProdHaftRL 2024", "pld prodhaftrl-2024 produkthaftungs-rl-2024"),
    ("32019L1937", "Whistleblower-RL", "whistleblower-rl hinweisgeber-rl whistleblowing-rl hsrl"),
    ("32002L0058", "ePrivacy-RL", "eprivacy eprivacy-rl e-privacy-rl"),
    ("32010L0013", "AVMD-RL", "avmd-rl avmdrl"),
    ("32019L0790", "DSM-RL", "dsm-rl urheberrechts-rl-2019"),
    ("32001L0029", "InfoSoc-RL", "infosoc-rl urheberrechts-rl"),
    ("32000L0031", "E-Commerce-RL", "e-commerce-rl ecrl ecommerce-rl"),
    ("32006L0123", "DL-RL", "dienstleistungs-rl dlrl dienstleistungsrichtlinie"),
    ("32003L0088", "Arbeitszeit-RL", "arbeitszeit-rl arbeitszeitrichtlinie"),
    ("31996L0071", "Entsende-RL", "entsende-rl entsenderichtlinie"),
    ("31999L0070", "Befristungs-RL", "befristungs-rl"),
    ("32001L0023", "Betriebsübergangs-RL", "betriebsübergangs-rl"),
    ("32000L0078", "Gleichbehandlungsrahmen-RL", "gleichbehandlungsrahmen-rl rl-2000/78"),
    ("32015L2366", "PSD2", "psd2 psd-2 zahlungsdienste-rl"),
    ("32014L0065", "MiFID II", "mifid2 mifid-ii mifid"),
    ("32014R0600", "MiFIR", "mifir"),
    ("32013R0575", "CRR", "crr"),
    ("32013L0036", "CRD", "crd crd-iv crd4"),
    ("32017R1129", "Prospekt-VO", "prospekt-vo prospektverordnung"),
    ("32014R0596", "MAR", "mar marktmissbrauchs-vo"),
    ("32015L0849", "4. Geldwäsche-RL", "amld geldwäsche-rl 4.-geldwäsche-rl amld4"),
    ("32024R1624", "AMLR", "amlr geldwäsche-vo"),
    ("32019R2088", "SFDR", "sfdr offenlegungs-vo"),
    ("32020R0852", "Taxonomie-VO", "taxonomie-vo taxonomieverordnung"),
    ("32022L2464", "CSRD", "csrd"),
    ("32024L1760", "CSDDD", "csddd cs3d lieferketten-rl"),
    ("32006L0112", "MwStSystRL", "mwstsystrl mwst-systrl mwstrl mwst-rl"),
    ("32011R0282", "MwSt-DVO", "mwst-dvo mwstdvo"),
    ("32016L1164", "ATAD", "atad atad1 anti-steuervermeidungs-rl"),
    ("32018L0822", "DAC6", "dac6"),
    ("32011L0096", "Mutter-Tochter-RL", "mutter-tochter-rl mtrl"),
    ("32003L0049", "Zins-Lizenz-RL", "zins-lizenz-rl zlrl"),
    ("32009L0133", "Fusions-RL", "fusions-rl fusionsrichtlinie"),
    ("32022L2523", "Mindeststeuer-RL", "pillar2 pillar-2 mindeststeuer-rl globe-rl"),
    ("32013R0952", "UZK", "uzk zollkodex ucc unionszollkodex"),
    ("32004R0139", "FKVO", "fkvo fusionskontroll-vo"),
    ("32003R0001", "Kartell-VO", "kartell-vo vo-1/2003"),
    ("32022R0720", "Vertikal-GVO", "vertikal-gvo vgvo"),
    ("32014R0651", "AGVO", "agvo"),
    ("32023R2831", "De-minimis-VO", "de-minimis-vo de-minimis"),
    ("32023R0956", "CBAM", "cbam"),
    ("32023R1115", "EUDR", "eudr entwaldungs-vo"),
    ("32019L0882", "EAA", "eaa barrierefreiheits-rl"),
    ("32014L0024", "Vergabe-RL", "vergabe-rl vergaberichtlinie"),
    ("32014L0025", "Sektoren-RL", "sektoren-rl"),
    ("32014L0023", "Konzessions-RL", "konzessions-rl"),
    ("32004R0261", "Fluggastrechte-VO", "fluggastrechte-vo fluggastrechte fgrvo"),
    ("32006R1907", "REACH", "reach reach-vo"),
    ("32017R0745", "MDR", "mdr medizinprodukte-vo"),
]
# Directives cited by subject. Only the Quick Search rules know them: in the Jev catalogue
# (lawcatalog.py) every one of them would match "Richtlinie" and crowd out the BMF-Richtlinien.
_SHORT_SUBJECT = [
    ("31991L0676", "Nitrat-RL", "nitrat-rl nitratrichtlinie nitratrl"),
    ("32011L0092", "UVP-RL", "uvp-rl uvprl uvprichtlinie rl-2011/92"),
    ("31992L0043", "FFH-RL", "ffh-rl ffh ffhrichtlinie habitat-rl habitatrichtlinie"),
    ("32009L0147", "Vogelschutz-RL", "vogelschutz-rl vogelschutzrichtlinie vs-rl"),
    ("32000L0060", "WRRL", "wrrl wasserrahmen-rl wasserrahmenrichtlinie"),
    ("32008L0098", "Abfallrahmen-RL", "abfallrahmen-rl abfallrahmenrichtlinie abfall-rl arrl"),
    ("32010L0075", "IE-RL", "ie-rl industrieemissions-rl industrieemissionsrichtlinie ied"),
    ("32001L0042", "SUP-RL", "sup-rl strategische-umweltprüfung-rl"),
    ("32012L0018", "Seveso-III-RL", "seveso-iii-rl seveso-rl seveso-iii sevesorichtlinie"),
    ("32003L0004", "Umweltinformations-RL", "umweltinformations-rl uirl umweltinformationsrichtlinie"),
    ("32004L0035", "Umwelthaftungs-RL", "umwelthaftungs-rl uhrl umwelthaftungsrichtlinie"),
    ("32007L0060", "Hochwasser-RL", "hochwasser-rl hochwasserrichtlinie hwrl"),
    ("32006L0118", "Grundwasser-RL", "grundwasser-rl grundwasserrichtlinie gwrl"),
    ("31999L0031", "Deponie-RL", "deponie-rl deponierichtlinie"),
    ("32020L2184", "Trinkwasser-RL", "trinkwasser-rl trinkwasserrichtlinie"),
    ("32018L2001", "Erneuerbare-Energien-RL", "erneuerbare-energien-rl ee-rl red-ii redii"),
    ("32003L0035", "Öffentlichkeitsbeteiligungs-RL", "öffentlichkeitsbeteiligungs-rl öb-rl"),
]
SHORT: dict[str, tuple[str, str]] = {}


def _nkey(s: str) -> str:
    return re.sub(r"[\s.\-_]", "", s.lower())


for _celex, _label, _keys in _SHORT + _SHORT_SUBJECT:
    for _k in _keys.split() + [_label]:
        SHORT[_nkey(_k)] = (_celex, _label)
LABEL_BY_CELEX = {c: lab for c, lab, _ in _SHORT + _SHORT_SUBJECT}


def lookup_name(name: str) -> tuple[str, str] | None:
    """'DSGVO' -> ('32016R0679', 'DSGVO'); treaties -> ('12016E', 'AEUV')."""
    k = name.strip().lower()
    if k in TREATY_ALIASES:
        t = TREATY_ALIASES[k]
        return TREATIES[t][0], t
    return SHORT.get(_nkey(name))


# ====================================================================== CELEX helpers
TYPE_LETTER = {"VO": "R", "RL": "L", "Beschl.": "D", "Empf": "H"}
TYPE_WORDS = {
    "VO": r"vo|verordnung|eu-vo|eg-vo|dvo|durchführungs-?verordnung|del\.?\s*vo|delegierte\s+verordnung|"
          r"regulation|reg",
    "RL": r"rl|richtlinie|eu-rl|eg-rl|del\.?\s*rl|delegierte\s+richtlinie|durchführungs-?richtlinie|"
          r"directive|dir",
    "Beschl.": r"beschluss|durchführungs-?beschluss|delegierter\s+beschluss|entscheidung|decision",
    "Empf": r"empfehlung|recommendation",
}
NAME_LONG = {"VO": "Verordnung", "RL": "Richtlinie", "Beschl.": "Beschluss", "Empf": "Empfehlung"}
_ORG = r"(?:\(\s*(?:eu|eg|ewg|euratom|eu\s*,\s*euratom|gasp)\s*\)\s*)?"
RE_ACT = re.compile(
    rf"^(?P<typ>{'|'.join(f'(?P<t{i}>{w})' for i, w in enumerate(TYPE_WORDS.values()))})\.?\s*{_ORG}"
    r"(?:nr\.?\s*)?(?P<a>\d{1,4})\s*/\s*(?P<b>\d{1,4})(?:\s*/\s*(?P<suf>eg|ewg|eu|euratom|ege))?$", re.I)
RE_CELEX = re.compile(r"^(?:celex[:\s]*)?([0-9ce])(\d{4})([a-z]{1,2})(\d{1,4}[a-z]?(?:\(\d{1,2}\))?)"
                      r"(?:-(\d{8}))?(?:/txt)?$", re.I)
RE_ECLI_EU = re.compile(r"^ecli:eu:([ctf]):(\d{4}):(\d+)$", re.I)
RE_CASE = re.compile(r"^(?:(?P<pre>rs\.?|rechtssache|verb\.?\s*rs\.?|case|eugh|eug|urteil|sa|schlussanträge|"
                     r"ga|beschluss)\s*)?(?P<court>[ctf])\s*[-‑–]\s*(?P<nr>\d{1,4})\s*/\s*(?P<yy>\d{2})"
                     r"(?:\s*(?P<p>p|rec|r|ppu))?$", re.I)
RE_CASE_OLD = re.compile(r"^(?:rs\.?|rechtssache|eugh)\s*(?P<nr>\d{1,4})\s*/\s*(?P<yy>\d{2})$", re.I)
RE_COM = re.compile(r"^com\s*\(?\s*(\d{4})\s*\)?\s*(\d{1,4})(?:\s*(?:final|endg(?:ültig)?\.?))?$", re.I)
RE_EUSEARCH = re.compile(r"^(eu|eur-?lex|unionsrecht|eugh|eug)\s*[:\s]\s*(.+)$", re.I)


def act_number(a: str, b: str, suffix: str | None = None, nr_hint: bool = False) -> tuple[int, int] | None:
    """('2016','679') -> (2016, 679); ('1049','2001') -> (2001, 1049); ('95','46','eg') -> (1995, 46)."""
    x, y = int(a), int(b)
    this = dt.date.today().year

    def is_year(v: str) -> bool:
        return len(v) == 4 and 1952 <= int(v) <= this

    if is_year(a) and int(a) >= 2015 and not nr_hint:
        return x, y
    if is_year(b):
        return y, x
    if is_year(a):
        return x, y
    if len(a) == 2 and (suffix or len(b) <= 4):
        return (1900 + x if x > 50 else 2000 + x), y
    return None


def act_celex(typ: str, year: int, num: int) -> str:
    return f"3{year}{TYPE_LETTER[typ]}{num:04d}"


def parse_act(text: str) -> tuple[str, str] | None:
    """'vo 2016/679' -> ('32016R0679', 'VO 2016/679'); 'RL 95/46/EG' -> ('31995L0046', 'RL 95/46')."""
    s = re.sub(r"\s+", " ", text.strip().lower())
    m = RE_ACT.match(s)
    if not m:
        return None
    typ = next(t for i, t in enumerate(TYPE_WORDS) if m.group(f"t{i}"))
    yn = act_number(m["a"], m["b"], m["suf"], nr_hint="nr" in s)
    if not yn:
        return None
    year, num = yn
    celex = act_celex(typ, year, num)
    short = {"VO": "VO", "RL": "RL"}.get(typ) or NAME_LONG[typ]
    return celex, LABEL_BY_CELEX.get(celex) or f"{short} {year}/{num}"


def case_celex(court: str, nr: int, yy: str, doc: str = "J") -> str:
    """('C', 311, '18', 'J') -> 62018CJ0311. doc: J judgment, C AG opinion, O order."""
    y = int(yy)
    year = (1900 + y) if y > 50 else (2000 + y)
    return f"6{year}{court.upper()}{doc}{nr:04d}"


def case_candidates(court: str, nr: int, yy: str) -> list[str]:
    court = court.upper()
    if court == "F":        # Civil Service Tribunal
        return [case_celex("F", nr, yy, d) for d in "JO"]
    return [case_celex(court, nr, yy, d) for d in ("J", "C", "O", "V", "P")]


def case_label(celex: str) -> str:
    """62018CJ0311 -> C-311/18 (old cases without court letter: 61962CJ0026 -> 26/62)."""
    m = re.match(r"^6(\d{4})([CTF])([A-Z])(\d{4})", celex)
    if not m:
        return celex
    year, court, _, nr = m.groups()
    yy = year[2:]
    if int(year) < 1989 and court == "C":
        return f"{int(nr)}/{yy}"
    return f"{court}-{int(nr)}/{yy}"


def kind_of(celex: str) -> str:
    """Badge label for a CELEX number."""
    c = celex.upper()
    sector = c[:1]
    if sector == "0":
        return "EU-kons"
    if sector == "1":
        return "EU-Vtr"
    if sector == "6":
        m = re.match(r"^6\d{4}([CTF])([A-Z])", c)
        if m:
            court, doc = m.groups()
            if doc in ("C", "V", "P"):
                return "GA" if doc == "C" else "EuGH"
            return "EuG" if court in ("T", "F") else "EuGH"
        return "EuGH"
    if sector == "5":
        return "COM" if "PC" in c[5:7] or c[5:7] in ("DC", "SC") else "EU"
    if sector in ("3", "2"):
        letter = c[5:6]
        return {"R": "EU-VO", "L": "EU-RL", "D": "Beschl.", "H": "EU-Empf"}.get(letter, "EU")
    return "EU"


def doc_type_name(celex: str) -> str:
    c = celex.upper()
    if c[:1] == "6":
        doc = c[6:7]
        return {"J": "Urteil", "C": "Schlussanträge", "O": "Beschluss", "V": "Gutachten",
                "P": "Stellungnahme"}.get(doc, "Rechtsprechung")
    return {"EU-VO": "Verordnung", "EU-RL": "Richtlinie", "Beschl.": "Beschluss", "EU-Empf": "Empfehlung",
            "EU-kons": "Konsolidierte Fassung", "EU-Vtr": "Vertrag", "COM": "COM-Dokument"}.get(kind_of(c), "EU")


def base_of_consolidated(celex: str) -> str:
    """02016R0679-20160504 -> 32016R0679."""
    m = re.match(r"^0(\d{4}[A-Z]\d{4})", celex.upper())
    return "3" + m.group(1) if m else celex


def label_for(celex: str) -> str:
    c = celex.upper()
    if c in LABEL_BY_CELEX:
        return LABEL_BY_CELEX[c]
    for t, (base, _, _) in TREATIES.items():
        if c == base:
            return t
    if c[:1] == "6":
        return case_label(c)
    if c[:1] == "0":
        b = base_of_consolidated(c)
        return LABEL_BY_CELEX.get(b) or label_for(b)
    m = re.match(r"^3(\d{4})([RLDH])(\d{4})", c)
    if m:
        typ = {"R": "VO", "L": "RL", "D": "Beschluss", "H": "Empfehlung"}[m.group(2)]
        return f"{typ} {m.group(1)}/{int(m.group(3))}"
    m = re.match(r"^5(\d{4})PC(\d{4})", c)
    if m:
        return f"COM({m.group(1)}) {int(m.group(2))}"
    return c


def web_url(celex: str) -> str:
    return EURLEX_WEB + celex


# ====================================================================== SPARQL
async def sparql(http: httpx.AsyncClient, query: str, timeout: float = 30.0) -> list[dict[str, str]]:
    r = await http.get(SPARQL, params={"query": PREFIX + query, "format": "application/sparql-results+json"},
                       headers={**HEADERS, "Accept": "application/sparql-results+json"}, timeout=timeout)
    r.raise_for_status()
    try:
        rows = r.json()["results"]["bindings"]
    except (ValueError, KeyError) as e:
        raise EurLexError(f"SPARQL-Antwort unlesbar: {e}") from e
    return [{k: v.get("value", "") for k, v in row.items()} for row in rows]


def _lit(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"^^<http://www.w3.org/2001/XMLSchema#string>'


async def metadata(http: httpx.AsyncClient, celexes: list[str]) -> dict[str, dict]:
    """{celex: {work, title, date, ecli, in_force}} for the given CELEX numbers (DE title)."""
    if not celexes:
        return {}
    vals = ", ".join(_lit(c) for c in celexes)
    q = f"""SELECT ?celex ?w ?t ?d ?ecli ?force WHERE {{
      ?w cdm:resource_legal_id_celex ?celex . FILTER(?celex IN ({vals}))
      OPTIONAL {{ ?e cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <{LANG}DEU> ;
                 cdm:expression_title ?t }}
      OPTIONAL {{ ?w cdm:work_date_document ?d }}
      OPTIONAL {{ ?w cdm:case-law_ecli ?ecli }}
      OPTIONAL {{ ?w cdm:resource_legal_in-force ?force }}
    }}"""
    out: dict[str, dict] = {}
    for r in await sparql(http, q):
        c = r["celex"]
        cur = out.setdefault(c, {"work": r.get("w"), "title": "", "date": "", "ecli": "", "in_force": None})
        cur["title"] = cur["title"] or r.get("t", "")
        cur["date"] = cur["date"] or r.get("d", "")
        cur["ecli"] = cur["ecli"] or r.get("ecli", "")
        if r.get("force") not in (None, ""):
            cur["in_force"] = r["force"] in ("1", "true")
    return out


async def by_ecli(http: httpx.AsyncClient, ecli: str) -> list[str]:
    rows = await sparql(http, f"SELECT DISTINCT ?celex WHERE {{ ?w cdm:case-law_ecli {_lit(ecli.upper())} ."
                              " ?w cdm:resource_legal_id_celex ?celex }")
    return sorted({r["celex"] for r in rows if re.fullmatch(r"6\d{4}[A-Z]{2}\d{4}", r["celex"])})


async def consolidated_versions(http: httpx.AsyncClient, celex: str) -> list[str]:
    """All consolidated versions of a basic act, newest first ('02016R0679-20160504', …)."""
    prefix = "0" + celex[1:] + "-"
    rows = await sparql(http, f"""SELECT DISTINCT ?c WHERE {{
      ?w cdm:resource_legal_id_celex {_lit(celex)} .
      ?k cdm:act_consolidated_consolidates_resource_legal ?w . ?k cdm:resource_legal_id_celex ?c .
      FILTER(STRSTARTS(STR(?c), "{prefix}")) }}""")
    return sorted({r["c"] for r in rows}, reverse=True)


async def interpreting_cases(http: httpx.AsyncClient, celex: str, limit: int = 60) -> list[dict]:
    """CJEU/GC case law that interprets the act, newest first."""
    rows = await sparql(http, f"""SELECT DISTINCT ?c ?ecli ?d ?t WHERE {{
      ?w cdm:resource_legal_id_celex {_lit(celex)} .
      ?case cdm:case-law_interpretes_resource_legal ?w ; cdm:resource_legal_id_celex ?c .
      OPTIONAL {{ ?case cdm:case-law_ecli ?ecli }} OPTIONAL {{ ?case cdm:work_date_document ?d }}
      OPTIONAL {{ ?e cdm:expression_belongs_to_work ?case ; cdm:expression_uses_language <{LANG}DEU> ;
                 cdm:expression_title ?t }}
    }} ORDER BY DESC(?d) LIMIT {limit}""")
    seen, out = set(), []
    for r in rows:
        if r["c"] in seen or not re.fullmatch(r"6\d{4}[A-Z]{2}\d{4}", r["c"]):
            continue
        seen.add(r["c"])
        out.append({"celex": r["c"], "ecli": r.get("ecli", ""), "date": r.get("d", ""), "title": r.get("t", "")})
    return out


async def search_titles(http: httpx.AsyncClient, text: str, case_law: bool = False,
                        limit: int = 40) -> list[dict]:
    """German title search (Virtuoso full text). Newest first."""
    words = [w for w in re.findall(r"[\wäöüÄÖÜß-]{3,}", text)][:6]
    if not words:
        return []
    expr = " AND ".join(f'"{w}*"' if len(w) >= 4 else f'"{w}"' for w in words)
    flt = 'FILTER(STRSTARTS(STR(?c), "6"))' if case_law else \
        'FILTER(REGEX(STR(?c), "^(3|1|5|0)") && !CONTAINS(STR(?c), "_"))'
    q = f"""SELECT DISTINCT ?c ?t ?d WHERE {{
      ?e cdm:expression_title ?t . ?t bif:contains '{expr.replace("'", " ")}' .
      ?e cdm:expression_uses_language <{LANG}DEU> ; cdm:expression_belongs_to_work ?w .
      ?w cdm:resource_legal_id_celex ?c . {flt}
      OPTIONAL {{ ?w cdm:work_date_document ?d }}
    }} ORDER BY DESC(?d) LIMIT {limit}"""
    seen, out = set(), []
    for r in await sparql(http, q, timeout=40.0):
        if r["c"] in seen:
            continue
        seen.add(r["c"])
        out.append({"celex": r["c"], "title": r.get("t", ""), "date": r.get("d", "")})
    return out


def clean_title(t: str | None) -> str:
    """Cellar titles of judgments use '#' as separator: 'Urteil … vom 16. Juli 2020.#Data …#Vorlage …'."""
    t = re.sub(r"\s*#\s*", " – ", (t or "").strip()).strip(" –")
    return re.sub(r"\s+", " ", t)


def hit_for(celex: str, title: str = "", date: str = "", ecli: str = "") -> Hit:
    c = celex.upper()
    title = clean_title(title)
    lab = label_for(c)
    sub = " · ".join(x for x in (doc_type_name(c), lab if lab != c else "", ecli, (date or "")[:10]) if x)
    return Hit(f"eu:{c}", Kind.EU, title or lab, sub, web_url=web_url(c), gz=lab if c[:1] == "6" else None,
               date=(date or "")[:10] or None, abbr=lab,
               meta={"celex": c, "badge": kind_of(c), "ecli": ecli})


# ====================================================================== full text
async def fetch_html(http: httpx.AsyncClient, celex: str, langs: tuple[str, ...] = ("deu",)) -> tuple[str, str]:
    """Returns (html, language). German first; then the given fallbacks."""
    last = ""
    down: httpx.HTTPError | None = None
    for lang in langs:
        try:
            headers = {**HEADERS, "Accept": "application/xhtml+xml, text/html;q=0.9",
                       "Accept-Language": lang}
            r = await http.get(CELLAR + celex, timeout=60.0, follow_redirects=False, headers=headers)
            if r.next_request is not None:
                target = r.next_request.url
                # Cellar can advertise its document URL over HTTP even for HTTPS requests.
                if target.scheme == "http" and target.host == "publications.europa.eu" and target.port in (None, 80):
                    target = target.copy_with(scheme="https", port=None)
                r = await http.get(target, timeout=60.0, follow_redirects=True, headers=headers)
        except httpx.HTTPError as e:
            last = str(e)
            down = e
            continue
        down = None
        if r.status_code == 200 and len(r.content) > 200:
            return r.text, lang
        last = f"Cellar HTTP {r.status_code}"
    if "deu" in langs:
        try:
            r = await http.get(EURLEX + celex, headers=HEADERS, timeout=40.0, follow_redirects=True)
            if r.status_code == 200 and len(r.content) > 500 and "x-amzn-waf-action" not in r.headers:
                return r.text, "deu"
            if r.headers.get("x-amzn-waf-action") or r.status_code == 202:
                last += "; EUR-Lex verlangt eine Browser-Prüfung (WAF)"
            else:
                last += f"; EUR-Lex HTTP {r.status_code}"
        except httpx.HTTPError as e:
            last += f"; EUR-Lex: {e}"
            if isinstance(down, SourceUnavailable) and isinstance(e, SourceUnavailable):
                raise e                      # Cellar and EUR-Lex both unreachable
    raise EurLexError(f"Kein Text für CELEX {celex} ({last})")


# ====================================================================== HTML -> blocks
_STYLE_RULES = [
    (re.compile(r"^(ti-art|title-article-norm|titrearticle)$"), "art"),
    (re.compile(r"^(sti-art|stitle-article-norm)$"), "h3"),
    (re.compile(r"^(doc-ti|title-doc-first|title-doc-last|eli-main-title|title-fam-member|hd-ti|"
                r"logo|titreobjet|titreobjet_cp|type|typedudocument|typedudocument_cp|statut)$"), "h1"),
    (re.compile(r"^(ti-section-\d|title-division-\d|title-grseq-\d|sum-title-\d|sectiontitle|"
                r"manualheading\d|ntoc\d|subtitle|ti-annex|title-annex-\d|title-gr-seq-level-\d|"
                r"heading\d|ti-grseq-\d)$"), "h2"),
    (re.compile(r"^(note|footnote|footnotes|footnoteref|coj-note)$"), "small"),
    (re.compile(r"^(hd-date|hd-lg|hd-oj|doc-end|separator|title-doc-oj-reference|arrow|modref|"
                r"hd-modifiers|disclaimer)$"), "skip"),
]
_SKIP_TAGS = {"script", "style", "head", "title", "noscript", "button", "svg", "img", "a-skip"}
_BLOCK_TAGS = {"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "blockquote", "dd", "dt", "section",
               "article", "caption", "pre"}
WS = re.compile(r"[ \t\r\n   ]+")


def _style_of(cls: str) -> str | None:
    for c in (cls or "").lower().split():
        c = re.sub(r"^(oj-|coj-)", "", c)
        for rx, style in _STYLE_RULES:
            if rx.match(c):
                return style
    return None


@dataclass
class _Row:
    depth: int
    cells: list[str] = field(default_factory=list)
    cur: list[str] | None = None
    emitted: bool = False
    count: bool = False         # judgment paragraph number in the first cell


class _EuParser(HTMLParser):
    """Tables / grid lists with a short first cell ("a)", "(1)", "—") become list items, nested
    lists are indented; judgment paragraph numbers ("coj-count") lead the paragraph."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.blocks: list[Block] = []
        self.buf: list[str] = []
        self.stack: list[tuple[str, str | None, str | None]] = []   # (tag, style, role)
        self.skip = 0
        self.rows: list[_Row] = []

    # ------------------------------------------------------------- helpers
    def _style(self) -> str:
        for _, st, _ in reversed(self.stack):
            if st:
                return st
        return "abs"

    @staticmethod
    def _text(parts: list[str]) -> str:
        return WS.sub(" ", "".join(parts)).strip()

    def _in_cell(self) -> bool:
        return bool(self.rows) and self.rows[-1].cur is not None

    def flush(self) -> None:
        if self._in_cell():
            return
        txt = self._text(self.buf)
        self.buf = []
        if not txt:
            return
        style = self._style()
        if style == "skip":
            return
        depth = len(self.rows)
        self.blocks.append(Block(style, txt, depth if style in ("abs", "li") else 0))

    def _close_cell(self) -> None:
        row = self.rows[-1]
        if row.cur is not None:
            row.cells.append(self._text(row.cur))
            row.cur = None

    def _emit_row(self, row: _Row) -> None:
        if row.cur is not None:
            row.cells.append(self._text(row.cur))
            row.cur = None
        cells = [c for c in row.cells if c]
        row.cells = []
        if not cells:
            return
        if row.emitted:            # text after a nested list inside the same item
            self.blocks.append(Block("abs", " ".join(cells), row.depth))
            return
        row.emitted = True
        first = cells[0]
        if len(cells) >= 2 and (len(first) <= 8 or row.count):
            rest = " ".join(cells[1:])
            if row.count and first.rstrip(".").isdigit():
                self.blocks.append(Block("abs", f"{first.rstrip('.')}  {rest}", 0))
            else:
                self.blocks.append(Block("li", f"{first} {rest}", row.depth))
        elif len(cells) == 1:
            self.blocks.append(Block("abs", first, max(0, row.depth - 1)))
        else:
            self.blocks.append(Block("table", " │ ".join(cells)))

    def _open_row(self) -> None:
        if self._in_cell():                    # nested list: emit the parent item first
            parent = self.rows[-1]
            self._emit_row(parent)
        else:
            self.flush()
        self.rows.append(_Row(depth=len(self.rows) + 1))

    def _end_row(self) -> None:
        row = self.rows.pop()
        self._emit_row(row)
        if self.rows and self.rows[-1].emitted and self.rows[-1].cur is None:
            self.rows[-1].cur = []             # continue inside the parent cell

    # ------------------------------------------------------------- parser API
    def handle_starttag(self, tag, attrs):
        if tag in _SKIP_TAGS:
            self.skip += 1
            return
        if self.skip:
            return
        cls = (dict(attrs).get("class") or "").lower()
        if tag == "br":
            (self.rows[-1].cur if self._in_cell() else self.buf).append("\n")
            return
        role = None
        if tag == "tr" or (tag == "div" and ("grid-container" in cls or cls.strip() == "grid-list")):
            self._open_row()
            role = "row"
        elif (tag in ("td", "th") or (tag == "div" and "grid-list-column" in cls)) and self.rows:
            row = self.rows[-1]
            if row.cur is not None:
                row.cells.append(self._text(row.cur))
            row.cur = []
            role = "cell"
        elif tag == "table":
            if not self._in_cell():
                self.flush()
            role = "table"
        if role:
            self.stack.append((tag, None, role))
            return
        if tag in _BLOCK_TAGS or re.fullmatch(r"h[1-6]", tag):
            if self._in_cell():
                row = self.rows[-1]
                if "count" in cls and not row.cells:
                    row.count = True
                if row.cur:
                    row.cur.append(" ")
                st = _style_of(cls)
                self.stack.append((tag, "skip" if st == "skip" else None, None))
                return
            self.flush()
            style = _style_of(cls)
            if style is None and tag in ("h1", "h2", "h3", "h4"):
                style = {"h1": "h1", "h2": "h2"}.get(tag, "h3")
            self.stack.append((tag, style, None))
            return
        if tag == "span":
            st = _style_of(cls)
            self.stack.append(("span", "skip" if st == "skip" else None, "inline"))

    def handle_endtag(self, tag):
        if tag in _SKIP_TAGS:
            self.skip = max(0, self.skip - 1)
            return
        if self.skip:
            return
        if tag not in _BLOCK_TAGS and tag not in ("span", "table", "tr", "td", "th") and \
                not re.fullmatch(r"h[1-6]", tag):
            return
        if not any(t == tag for t, _, _ in self.stack):
            return
        # pop up to (and including) the matching element
        while self.stack:
            t, st, role = self.stack.pop()
            if role == "cell" and self.rows:
                self._close_cell()
            elif role == "row" and self.rows:
                self._end_row()
            elif role is None and t != "span" and not self._in_cell():
                self._flush_with(st)
            if t == tag:
                break

    def _flush_with(self, style: str | None) -> None:
        # the element's own style must still apply while flushing its text
        self.stack.append(("_", style, None))
        self.flush()
        self.stack.pop()

    def handle_data(self, data):
        if self.skip:
            return
        if any(st == "skip" for _, st, _ in self.stack):
            return
        if self._in_cell():
            self.rows[-1].cur.append(data)
        else:
            self.buf.append(data)

    def close(self):
        super().close()
        while self.rows:
            self._emit_row(self.rows.pop())
        self.flush()


RE_KONS_HEADER = re.compile(r"^\d{5}[A-Z]\d{4}\s+—\s+[A-Z]{2}\s+—\s+\d{2}\.\d{2}\.\d{4}")
RE_LONE_NUM = re.compile(r"\(?\d{1,3}[a-z]?[.)]?|[a-z]{1,3}\)|—|–|-|•")


def eu_blocks(html: str) -> list[Block]:
    p = _EuParser()
    p.feed(html)
    p.close()
    out: list[Block] = []
    for b in p.blocks:
        t = "\n".join(x.strip() for x in b.text.split("\n")).strip()
        # consolidated texts: "(1)" / "1." in its own element, the paragraph text follows
        if out and out[-1].style in ("abs", "li") and RE_LONE_NUM.fullmatch(out[-1].text) and \
                b.style in ("abs", "li") and t:
            prev = out.pop()
            t = f"{prev.text} {t}"
            b = Block(prev.style, t, prev.indent)
        t = re.sub(r"[▼►◄]\s*[A-Z]?\d*\s*", "", t).strip() if re.match(r"^[▼►◄]", t) else t
        if not t or re.fullmatch(r"[▼►◄\s]+(?:[A-Z]\d*)?", t):
            continue
        if RE_KONS_HEADER.match(t):          # "02016R0679 — DE — 04.05.2016 — 000.003"
            continue
        out.append(Block(b.style, t, b.indent))
    return out


# ====================================================================== articles
RE_ART = re.compile(r"^(?:Artikel|Art\.?)\s+(\d+[a-z]*)\b\s*(.*)$", re.S | re.I)
RE_ANNEX = re.compile(r"^(ANHANG|ANLAGE|PROTOKOLL)\b\s*([IVXLC\d]+[a-z]*)?", re.I)


@dataclass
class Section:
    key: str              # "art6", "pre", "anh-I"
    label: str            # "Art 6", "Titel", "Anhang I"
    num: str | None       # "6"
    heading: str | None
    blocks: list[Block]


def sections(blocks: list[Block], title_label: str = "Titel") -> list[Section]:
    """Split an act into Eingangsteil (title, recitals), Art 1…n and annexes. Division headings
    (KAPITEL, ABSCHNITT, TITEL) are attached to the next article."""
    out: list[Section] = [Section("pre", title_label, None, None, [])]
    pending: list[Block] = []
    seen: dict[str, int] = {}

    def new(key: str, label: str, num: str | None) -> Section:
        n = seen.get(key, 0)
        seen[key] = n + 1
        s = Section(key if n == 0 else f"{key}~{n}", label, num, None, list(pending))
        pending.clear()
        out.append(s)
        return s

    cur = out[0]
    for b in blocks:
        txt = b.text
        if b.style == "art" or (b.style in ("ptitle", "h2", "h3") and RE_ART.match(txt) and len(txt) < 120):
            m = RE_ART.match(txt)
            if m:
                num = m.group(1)
                cur = new(f"art{num.lower()}", f"Art {num}", num)
                rest = m.group(2).strip()
                cur.blocks.append(Block("ptitle", f"Artikel {num}"))
                if rest:
                    cur.heading = rest.replace("\n", " ")
                    cur.blocks.append(Block("h3", cur.heading))
                continue
        if b.style in ("h1", "h2") and (m := RE_ANNEX.match(txt)) and len(txt) < 80 and len(out) > 1:
            label = f"{m.group(1).capitalize()} {m.group(2) or ''}".strip()
            cur = new("anh-" + (m.group(2) or str(len(out))).lower(), label, None)
            cur.blocks.append(Block("h2", txt))
            continue
        if b.style == "h3" and cur.num is not None and cur.heading is None and \
                len(cur.blocks) <= 1 + len([x for x in cur.blocks if x.style == "h2"]):
            cur.heading = txt
            cur.blocks.append(Block("h3", txt))
            continue
        if b.style == "h2" and len(out) > 1 and cur.key.startswith("art") and (
                pending or re.match(r"^(KAPITEL|ABSCHNITT|TITEL|TEIL|UNTERABSCHNITT)\b", txt, re.I)):
            pending.append(b)
            continue
        if b.style == "art":
            b = Block("ptitle", txt)
        if pending and cur.key.startswith("art"):
            cur.blocks.extend(pending)    # heading not followed by an article: keep in place
            pending.clear()
        cur.blocks.append(b)
    if pending:
        cur.blocks.extend(pending)
    if not out[0].blocks:
        out.pop(0)
    return out


def article_heading(blocks: list[Block]) -> str | None:
    """Heading of a single treaty article document (sti-art)."""
    for b in blocks[:6]:
        if b.style == "h3":
            return b.text
    return None
