"""Quick-search: turn what the user typed into precise RIS queries (deterministic rules).

Returns a list of candidate Query objects, best first. Anything not recognised becomes a
Kind.SEARCH query, which the service may hand to the optional LLM interpreter.
"""

from __future__ import annotations

import re

from . import eurlex
from .models import Kind, Query

# laws that are organised in Artikel rather than §
ARTIKEL_LAWS = {"b-vg", "bvg", "emrk", "stgg", "eu-v", "euv", "aeuv", "grc", "bvg-kinderrechte",
                "pers-frg", "ohg-bvg", "grundrechtecharta"}
ALIASES = {"bvg": "B-VG", "mrk": "EMRK", "stgg": "StGG", "ugb": "UGB", "abgb": "ABGB",
           "verfassung": "B-VG", "bundesverfassung": "B-VG", "strafgesetzbuch": "StGB",
           "zivilprozessordnung": "ZPO", "exekutionsordnung": "EO", "mietrechtsgesetz": "MRG",
           "konsumentenschutzgesetz": "KSchG", "dsg": "DSG", "avg": "AVG", "stpo": "StPO"}

RE_ECLI = re.compile(r"^ecli:at:([a-z0-9]+):(\d{4}):([a-z0-9.]+)$", re.I)
RE_RS = re.compile(r"^rs\s*(\d{7})$", re.I)
RE_BGBL = re.compile(
    r"^bgbl\.?\s*(?:(i{1,3}|[123])\b\.?)?\s*(?:nr\.?\s*)?(\d{1,4})\s*/\s*(\d{2,4})$", re.I)
RE_BGBL_YEARFIRST = re.compile(r"^bgbl\.?\s*(i{1,3}|[123])\.?\s*((?:19|20)\d{2})\s*/\s*(\d{1,4})$", re.I)
RE_VWGH = re.compile(r"^(?:(ra|ro|fr|fe|ko|ap|ms)\s*)?((?:19|20)\d{2})/(\d{2})/(\d{4})(?:-\d+)?$", re.I)
RE_VFGH = re.compile(r"^(g|v|e|b|u|w|a|ka|kr|kv|sv|st|wi|f|r)\s*(\d{1,5}(?:-\d+)?)/(\d{2,4})(?:\s*\(.*\))?$",
                     re.I)
RE_JUSTIZ = re.compile(r"^(\d{1,3})\s*([a-z]{1,5})\s*(\d{1,5})\s*/\s*(\d{2,4})\s*([a-z])?$", re.I)
RE_BVWG = re.compile(r"^([wlig]\d{3})\s+(\d{7}-\d+)$", re.I)
RE_LVWG = re.compile(r"^lvwg[-\s]", re.I)
RE_RV = re.compile(r"^(?:rv|regv|regierungsvorlagen?|erl(?:äuterungen)?\.?(?:\s*rv)?)\s*[:\s]\s*(.+)$", re.I)
RE_JUD = re.compile(r"^(?:jud(?:ikatur)?|rspr|rechtsprechung|entscheidungen|urteile|ogh|vfgh|vwgh)"
                    r"\s*(?:zu(?:m|r)?\s+)?(.+)$", re.I)
# Regierungsvorlage by number: "rv 958 xxvii", "958 d.b. xxvii. gp", "erläut rv 958 blgnr 27. gp"
RE_RV_HINT = re.compile(r"\b(rv|regv|regierungsvorlage|erl(?:äut\w*)?|eb|erlrv)\b|d\.\s?b\b|\bdb\b|beilagen|blg", re.I)
RE_RV_NR = re.compile(
    r"^(?:(?:erl(?:äut\w*)?|eb|erlrv)\.?\s*)?(?:(?:rv|regv|regierungsvorlage)\.?\s*)?(?:nr\.?\s*)?"
    r"(\d{1,5})\s*(?:d\.?\s?b\.?|db|der\s+beilagen|beilagen|blg\.?\s*nr\.?|blgnr\.?)?\s*"
    r"(?:zu\s+den\s+sten\.?\s*prot\w*\.?\s*(?:des\s+nr\.?)?|nr\.?)?\s*,?\s*"
    r"(?:([ivxl]+|\d{1,2})\.?\s*(?:gp\.?)?)?$", re.I)
# Findok
RE_BFG = re.compile(r"^(rv|rs|fsrv|ro|vh|ah|av|rd|rr)\s*/\s*(\d{7})\s*/\s*(\d{4})$", re.I)
# old UFS numbers: RV/0123-W/09, FSRV/0012-L/08
RE_UFS = re.compile(r"^(rv|fsrv|zrv|rd)\s*/\s*(\d{4})-([wlgsikf])/(\d{2})$", re.I)
# BMF business numbers: BMF-010203/0252-VI/6/2013, 2025-0.445.567
RE_BMF_GZ = re.compile(r"^(?:gz\s+)?(bmf-\d{6}/\d{4}-[ivx]+/\d+/\d{4}|20\d{2}-0\.\d{3}\.\d{3})$", re.I)
RICHTLINIEN = {"estr": "EStR", "lstr": "LStR", "kstr": "KStR", "ustr": "UStR", "lrl": "LRL",
               "umgrstr": "UmgrStR", "vpr": "VPR", "invfr": "InvFR", "gebr": "GebR", "stiftr": "StiftR",
               "grestr": "GrEStR", "kr": "KR", "bao-rl": "BAO-RL", "rae": "RAE", "dba-rl": "DBA-RL"}
RE_RL = re.compile(r"^([a-zäöü][a-zäöü-]*?)\s*((?:19|20)\d{2})?\s*,?\s*(?:rz\.?\s*(\d+[a-z]?))?$", re.I)
RE_RL_RZFIRST = re.compile(r"^rz\.?\s*(\d+[a-z]?)\s+([a-zäöü][a-zäöü-]*)\s*((?:19|20)\d{2})?$", re.I)
RE_FINDOK = re.compile(r"^(findok|bfg|bmf|richtlinien?|erlass|ufs)\s*[:\s]\s*(.+)$", re.I)
RE_SECTION = re.compile(r"^\d+[a-z]{0,2}$", re.I)
SUB_MARKERS = {"abs", "absatz", "z", "ziff", "ziffer", "lit", "litera", "satz", "s", "ua", "uz", "uabs",
               "unterabs", "unterabsatz", "buchst", "buchstabe", "nr", "ziff.", "spstr"}
TAIL_MARKERS = {"f", "ff", "ff.", "f.", "idgf", "aF", "nf", "iVm", "ivm"}
# "Nitrat-RL", "UVP-Richtlinie": a directive the short-title table does not know
RE_EU_DIRECTIVE = re.compile(r"^([a-zäöüß][a-zäöüß-]{2,}?)-(?:rl|richtlinie)$", re.I)
# "§ 1325 und 1326 abgb": further provisions; the first one opens
CONNECTORS = {"und", "bis", "sowie", "u", "oder", "bzw"}
RE_SECTION_RANGE = re.compile(r"^(\d+[a-z]{0,2})[-–]\d+[a-z]{0,2}$", re.I)
# "abgb 200 jahre": a quantity, not a provision (unless marked with § or Art.)
UNITS = {"jahr", "jahre", "jahren", "monat", "monate", "monaten", "tag", "tage", "tagen", "woche",
         "wochen", "stunde", "stunden", "minute", "minuten", "euro", "eur", "€", "%", "prozent", "mio",
         "million", "millionen", "mrd", "milliarde", "milliarden", "cent", "km", "kg", "qm", "m²", "ha",
         "personen", "mal", "stück", "seite", "seiten"}


def _clean(s: str) -> str:
    s = s.strip()
    s = s.replace("§§", "§ ").replace("§", " § ")
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def _norm_law(tokens: list[str]) -> str:
    law = " ".join(tokens).strip(" ,.;")
    return ALIASES.get(law.lower(), law)


def _court_from_word(w: str) -> str | None:
    return {"ogh": "Justiz", "vfgh": "Vfgh", "vwgh": "Vwgh", "bvwg": "Bvwg"}.get(w.lower())


def parse(raw: str) -> list[Query]:
    s = _clean(raw)
    if not s:
        return []
    low = s.lower()
    compact = re.sub(r"\s+", " ", low)

    # ---- identifiers first (cheap, unambiguous)
    if q := parse_eu(compact, s):
        return [q]
    if m := RE_ECLI.match(compact.replace(" ", "")):
        return [Query(Kind.DECISION, ecli=raw.strip().upper(), note="ECLI")]
    if m := RE_RS.match(compact):
        return [Query(Kind.DECISION, court="Justiz", rs=f"RS{m.group(1)}", note="Rechtssatznummer")]
    if m := (RE_BGBL_YEARFIRST.match(compact)):
        teil = _roman(m.group(1))
        return [Query(Kind.BGBL, bgbl_teil=teil, bgbl_jahr=m.group(2), bgbl_nr=m.group(3), note="BGBl")]
    if m := RE_BGBL.match(compact):
        teil = _roman(m.group(1)) if m.group(1) else "I"
        jahr = m.group(3)
        if len(jahr) == 2:
            jahr = ("20" if int(jahr) < 50 else "19") + jahr
        note = "BGBl" + ("" if m.group(1) else " (Teil I angenommen)")
        return [Query(Kind.BGBL, bgbl_teil=teil, bgbl_jahr=jahr, bgbl_nr=m.group(2), note=note)]
    if m := RE_BFG.match(compact):
        gz = f"{m.group(1).upper()}/{m.group(2)}/{m.group(3)}"
        return [Query(Kind.FINDOK, gz=gz, court="BFG", note="GZ BFG (Findok)")]
    if m := RE_UFS.match(compact):
        gz = f"{m.group(1).upper()}/{m.group(2)}-{m.group(3).upper()}/{m.group(4)}"
        return [Query(Kind.FINDOK, gz=gz, court="BFG", note="GZ UFS (Findok)")]
    if m := RE_BMF_GZ.match(compact):
        gz = m.group(1).upper() if m.group(1).lower().startswith("bmf") else m.group(1)
        return [Query(Kind.FINDOK, gz=gz, court="BMF", note="GZ BMF (Findok)")]
    if RE_RV_HINT.search(compact) and (m := RE_RV_NR.match(compact)):
        from .parlament import norm_gp
        return [Query(Kind.REGV, doc_nr=m.group(1), gp=norm_gp(m.group(2)), note="RV (Parlament)")]
    if q := _richtlinie(compact):
        return [q]
    if m := RE_FINDOK.match(s):
        reg = {"bfg": "BFG", "ufs": "BFG", "bmf": "BMF", "richtlinie": "BMF", "richtlinien": "BMF",
               "erlass": "BMF"}.get(m.group(1).lower())
        return [Query(Kind.FINDOK, text=m.group(2).strip(), court=reg, note="Findok-Suche")]
    if m := RE_RV.match(s):
        return [Query(Kind.REGV, text=m.group(1).strip(), note="Regierungsvorlage")]
    if m := RE_BVWG.match(compact):
        return [Query(Kind.DECISION, court="Bvwg", gz=f"{m.group(1).upper()} {m.group(2)}", note="GZ BVwG")]
    if m := RE_VWGH.match(compact):
        pre = (m.group(1) or "").capitalize()
        gz = f"{pre} {m.group(2)}/{m.group(3)}/{m.group(4)}".strip()
        return [Query(Kind.DECISION, court="Vwgh", gz=gz, note="GZ VwGH")]
    if m := RE_JUSTIZ.match(compact):
        senat, reg, nr, jahr, chk = m.groups()
        if reg.lower() not in SUB_MARKERS:
            gz = f"{senat}{reg.capitalize()}{nr}/{jahr}{chk or ''}"
            return [Query(Kind.DECISION, court="Justiz", gz=gz, note="GZ Justiz")]
    if m := RE_VFGH.match(compact):
        gz = f"{m.group(1).upper()} {m.group(2)}/{m.group(3)}"
        return [Query(Kind.DECISION, court="Vfgh", gz=gz, note="GZ VfGH")]
    if RE_LVWG.match(compact):
        return [Query(Kind.DECISION, court="Lvwg", gz=s, note="GZ LVwG")]

    # ---- "jud zu 1295 abgb": case law citing a norm
    if m := RE_JUD.match(s):
        court = _court_from_word(low.split()[0]) or "Justiz"
        inner = parse(m.group(1))
        if inner and inner[0].kind in (Kind.NORM, Kind.LAW):
            q = inner[0]
            norm = f"{q.section} {q.law}" if q.section else q.law
            return [Query(Kind.DECISION, court=court, text=norm, note="Judikatur zur Norm")]
        return [Query(Kind.DECISION, court=court, text=m.group(1), note="Judikatur-Volltext")]

    # ---- norm citation: "§ 533 abgb", "533 abgb", "abgb 533", "art 7 b-vg", "1295 abs 2 abgb"
    toks = s.split(" ")
    section_type = "Paragraph"
    section = None
    law_toks: list[str] = []
    skip_next = False
    explicit = False
    for i, t in enumerate(toks):
        tl = t.lower().strip(",.;")
        if skip_next:
            skip_next = False
            continue
        if tl == "§":
            explicit = True
            continue
        if tl in ("art", "art.", "artikel"):
            section_type, explicit = "Artikel", True
            continue
        if tl in ("anl", "anl.", "anlage"):
            section_type, explicit = "Anlage", True
            continue
        if tl in ("erwg", "erwgr", "erwägungsgrund", "erw", "erwgrd", "rec", "recital"):
            section_type, explicit = "Erwägungsgrund", True
            continue
        if tl in SUB_MARKERS:
            skip_next = True
            continue
        if tl in TAIL_MARKERS:
            continue
        if law_toks and not explicit and re.fullmatch(r"(?:19|20)\d{2}", tl) and \
                i > 0 and toks[i - 1].lower().strip(",.;") not in SUB_MARKERS:
            law_toks.append(t.strip(",;"))   # 'kstg 1988', '11 kstg 1988': year of the law's name
            continue
        nxt = toks[i + 1].lower().strip(",.;") if i + 1 < len(toks) else ""
        if section is not None and tl in CONNECTORS and RE_SECTION.match(nxt):
            skip_next = True
            continue
        if section is None and (m := RE_SECTION_RANGE.match(tl)):
            section = m.group(1)
            continue
        if section is None and RE_SECTION.match(tl):
            if not explicit and nxt in UNITS:
                law_toks.append(t.strip(",;"))
                continue
            section = re.sub(r"(?<=\d)ff$", "", tl)   # "1295ff": and the following ones
            continue
        if section is not None and RE_SECTION.match(tl) and not law_toks:
            continue  # "1295 1296 abgb" – keep first
        law_toks.append(t.strip(",;"))
    law = _norm_law(law_toks)

    if law and (eu := _eu_law(law)):
        celex, label = eu
        if section:
            badge = "EU-Vtr" if celex[:1] == "1" else eurlex.kind_of(celex)
            return [Query(Kind.EU, law=label, celex=celex, section=section,
                          section_type="Erwägungsgrund" if section_type == "Erwägungsgrund" else "Artikel",
                          badge=badge, note="EU-Norm (EUR-Lex)")]
        if len(law_toks) <= 4:
            return [Query(Kind.EU, law=label, celex=celex, badge=eurlex.kind_of(celex),
                          note="EU-Rechtsakt (EUR-Lex)")]

    if section and law:
        if section_type == "Paragraph" and not explicit and law.lower() in ARTIKEL_LAWS:
            section_type = "Artikel"
        return [Query(Kind.NORM, law=law, section=section, section_type=section_type,
                      note="Normzitat")]
    if law and len(law_toks) <= 3 and not section:
        # bare law name/abbreviation – resolver decides if it is a law; else full text
        out = [Query(Kind.LAW, law=law, note="Gesetz"), Query(Kind.SEARCH, text=s, note="Volltext")]
        if len(law_toks) == 1 and (m := RE_EU_DIRECTIVE.match(law)):
            # "Nitrat-RL": an EU directive by its subject; EUR-Lex titles name the subject
            out.insert(0, Query(Kind.EU, text=f"{m.group(1)} Richtlinie", badge="EU-RL",
                                note="EU-Richtlinie (EUR-Lex)"))
        return out
    return [Query(Kind.SEARCH, text=s, note="Volltext")]


def _eu_law(law: str) -> tuple[str, str] | None:
    """'DSGVO' / 'AEUV' / 'VO 2016/679' / 'Richtlinie (EU) 2019/1937' -> (celex, label)."""
    return eurlex.lookup_name(law) or eurlex.parse_act(law)


def parse_eu(compact: str, s: str) -> Query | None:
    """EU identifiers: CELEX, ECLI:EU, case numbers, COM documents, act numbers, 'eu …' search."""
    flat = compact.replace(" ", "")
    if m := eurlex.RE_ECLI_EU.match(flat):
        return Query(Kind.EU, ecli=flat.upper(), badge="EuG" if m.group(1).lower() == "t" else "EuGH",
                     note="ECLI (EuGH/EuG)")
    if (m := eurlex.RE_CELEX.match(flat)) and len(flat) >= 9:
        celex = flat.upper().removeprefix("CELEX:").removeprefix("CELEX").removesuffix("/TXT")
        return Query(Kind.EU, celex=celex, badge=eurlex.kind_of(celex), note="CELEX-Nummer")
    if m := eurlex.RE_CASE.match(compact):
        court = m["court"].upper()
        pre = (m["pre"] or "").lower().rstrip(".")
        opinion = pre in ("sa", "schlussanträge", "ga")
        case = f"{court}-{int(m['nr'])}/{m['yy']}"
        badge = "GA" if opinion else ("EuG" if court in ("T", "F") else "EuGH")
        return Query(Kind.EU, case=case, court=court, gz=m["nr"], text=m["yy"], badge=badge,
                     note="Rechtssache " + ("(Schlussanträge)" if opinion else "EuGH/EuG"))
    if m := eurlex.RE_CASE_OLD.match(compact):
        case = f"{int(m['nr'])}/{m['yy']}"
        return Query(Kind.EU, case=case, court="C", gz=m["nr"], text=m["yy"], badge="EuGH",
                     note="Rechtssache (alt)")
    if m := eurlex.RE_COM.match(compact):
        celex = f"5{m.group(1)}PC{int(m.group(2)):04d}"
        return Query(Kind.EU, celex=celex, law=f"COM({m.group(1)}) {int(m.group(2))}", badge="COM",
                     note="Kommissionsvorschlag")
    if act := eurlex.parse_act(compact):
        celex, label = act
        return Query(Kind.EU, celex=celex, law=label, badge=eurlex.kind_of(celex), note="EU-Rechtsakt")
    if m := eurlex.RE_EUSEARCH.match(s):
        word = m.group(1).lower()
        case_law = word in ("eugh", "eug")
        return Query(Kind.EU, text=m.group(2).strip(), court="C" if case_law else None,
                     badge="EuGH" if case_law else "EU", note="EUR-Lex-Suche" + (" (Rechtsprechung)"
                                                                                  if case_law else ""))
    return None


def _richtlinie(compact: str) -> Query | None:
    """'estr rz 102', 'EStR 2000 Rz 102', 'rz 102 estr', 'lstr' -> Findok Richtlinie."""
    abk = year = rz = None
    if m := RE_RL_RZFIRST.match(compact):
        rz, abk, year = m.groups()
    elif m := RE_RL.match(compact):
        abk, year, rz = m.groups()
    if not abk:
        return None
    key = abk.lower()
    if key not in RICHTLINIEN and not (rz and re.search(r"(r|rl)$", key)):
        return None
    name = RICHTLINIEN.get(key, abk)
    if year:
        name = f"{name} {year}"
    return Query(Kind.FINDOK, law=name, section=rz, note="Richtlinie (Findok)")


def _roman(x: str) -> str:
    x = x.upper()
    return {"1": "I", "2": "II", "3": "III"}.get(x, x)
