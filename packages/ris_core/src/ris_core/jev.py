"""Quick-search fallback with Jev (TypeSafe System One): free text -> Query candidates.

Jev never generates text; it answers typed questions about a state. So the free text is
turned into a handful of *closed* decisions, all asked in ONE request (they run in parallel):

  art              Choice  document type (norm, gesetz, entscheidung, … eugh, volltext)
  gesetz           Choice  which law – options pre-filtered offline from the catalogue (<= 255)
  gesetz_genannt   Noul    companion: does the input refer to one specific law at all?
  gericht          Choice  OGH/Justiz, VfGH, VwGH, BVwG, LVwG, DSB, BFG, EuGH, EuG
  gericht_genannt  Noul    companion: is a court named or implied?
  paragraph        Choice  over numbers found by regex in the input ('pre-parsed' pattern)
  rechtsprechung   Noul    does the user want case law rather than the norm text?
  kontext_bezug    Noul    does the input refer to the document that is open right now?

Code composes the answers into Query objects and routes on the probability of the option it
would act on (least certain judgement of the composed call): >= OPEN_AT open directly,
>= LIST_AT offer the top candidates, otherwise plain full-text search (as without AI).
Answers are cached in the store, so the same input with the same context costs nothing twice.

Key: TYPESAFE_API_KEY (read by the SDK). Model: RIS_NAVIGATOR_JEV_MODEL (default pinned
jev-1.14.0, since the thresholds below were chosen for it). Package: `uv sync --extra jev`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from dataclasses import dataclass, field
from itertools import product

from . import eurlex
from .lawcatalog import BY_KEY, LawInfo, candidates as law_candidates
from .models import Kind, Query

MODEL = os.environ.get("RIS_NAVIGATOR_JEV_MODEL", "jev-1.14.0")
TIMEOUT = float(os.environ.get("RIS_NAVIGATOR_JEV_TIMEOUT", "1.5"))
OPEN_AT = 0.80          # act directly
LIST_AT = 0.45          # show the top candidates
YES, NO = 0.7, 0.3      # Noul bands (docs: starting points 0.7 / 0.3)
NONE = "keiner"
CACHE_AGE = 14 * 24 * 3600

KINDS: dict[str, dict] = {
    "norm": {"was": "die Regelung zu einem Thema in einem Gesetz oder EU-Rechtsakt (Paragraph/Artikel), "
                    "auch wenn nur das Thema genannt ist",
             "beispiele": ["Notwehr", "Kündigungsfrist Angestellte", "Rechtmäßigkeit der Verarbeitung DSGVO",
                           "Diebstahl", "Verjährung Schadenersatz"],
             "nicht": "Urteile/Rechtsprechung zu einer Norm (das ist 'entscheidung')"},
    "gesetz": {"was": "ein ganzes Gesetz bzw. sein Inhaltsverzeichnis, ohne bestimmte Bestimmung",
               "beispiele": ["das Mietrechtsgesetz", "Gesetz über Wohnungseigentum"]},
    "entscheidung": {"was": "Gerichtsentscheidungen/Urteile/Judikatur, auch Rechtsprechung zu einer Norm",
                     "beispiele": ["OGH Urteile zur Laesio enormis", "Judikatur zu Mietzinsminderung",
                                   "VwGH Erkenntnis Parkstrafe"]},
    "rechtssatz": {"was": "Rechtssätze (Leitsätze) des OGH/VfGH/VwGH zu einer Rechtsfrage",
                   "beispiele": ["Rechtssatz zur Schadensminderungspflicht"]},
    "bgbl": {"was": "eine Kundmachung im Bundesgesetzblatt (Gesetzesänderung, Novelle als BGBl)",
             "beispiele": ["BGBl Novelle Mietrecht 2023 Kundmachung"]},
    "regierungsvorlage": {"was": "eine Regierungsvorlage, Gesetzesentwurf oder die Erläuterungen dazu",
                          "beispiele": ["Erläuterungen zum Erbrechts-Änderungsgesetz",
                                        "Gesetzesentwurf Mietpreisbremse"]},
    "findok_richtlinie": {"was": "eine Richtlinie des Finanzministeriums (EStR, LStR, UStR …) in Findok",
                          "beispiele": ["Einkommensteuerrichtlinien Liebhaberei Vermietung",
                                        "Lohnsteuerrichtlinien Pendlerpauschale"]},
    "bfg": {"was": "Entscheidungen des Bundesfinanzgerichts (Steuerstreit)",
            "beispiele": ["BFG Erkenntnis Liebhaberei Ferienwohnung"]},
    "eu_rechtsakt": {"was": "EU-Recht: Verordnung, Richtlinie, Beschluss, EU-Verträge, Grundrechtecharta",
                     "beispiele": ["EU-Verordnung künstliche Intelligenz", "Whistleblower Richtlinie EU"]},
    "eugh": {"was": "Urteile oder Schlussanträge des EuGH bzw. EuG",
             "beispiele": ["EuGH Urteil Vorratsdatenspeicherung", "EuGH Schrems"]},
    "volltext": {"was": "Stichwortsuche nur dann, wenn weder ein Gesetz noch ein Gericht noch eine "
                        "Dokumentart erkennbar ist",
                 "beispiele": ["Hundehaltung Gemeindebau", "Photovoltaik Förderung"],
                 "nicht": "Themen, die ein bestimmtes Gesetz regelt (das ist 'norm')"},
}
KIND_LABEL = {"norm": "Norm", "gesetz": "Gesetz", "entscheidung": "Entscheidung", "rechtssatz": "Rechtssatz",
              "bgbl": "BGBl", "regierungsvorlage": "RV", "findok_richtlinie": "Richtlinie", "bfg": "BFG",
              "eu_rechtsakt": "EU-Recht", "eugh": "EuGH", "volltext": "Volltext"}

COURTS: dict[str, tuple[str, str]] = {      # key -> (description, RIS Applikation / target)
    "ogh": ("Oberster Gerichtshof und ordentliche Gerichte (Zivil- und Strafsachen)", "Justiz"),
    "vfgh": ("Verfassungsgerichtshof", "Vfgh"),
    "vwgh": ("Verwaltungsgerichtshof", "Vwgh"),
    "bvwg": ("Bundesverwaltungsgericht (z. B. Asyl, Bundesverwaltung)", "Bvwg"),
    "lvwg": ("Landesverwaltungsgerichte", "Lvwg"),
    "dsb": ("Datenschutzbehörde", "Dsk"),
    "bfg": ("Bundesfinanzgericht (Steuern)", "BFG"),
    "eugh": ("Gerichtshof der Europäischen Union (EuGH)", "EuGH"),
    "eug": ("Gericht der Europäischen Union (EuG)", "EuG"),
}

RE_NUM = re.compile(r"(?:(§§?|art\.?|artikel|rz\.?|randzahl|erwg)\s*)?(\d{1,4}[a-z]?)\b", re.I)
STOP = set("""der die das den dem des ein eine einer eines einem einen und oder zu zur zum im in ist
was wie wann wo wer bei mit von für fuer auf aus nach über ueber unter gegen ohne um an am als
gilt gelten welche welcher welches wird werden kann darf muss ich mein meine mir mich man nicht
frage fragen suche gibt es habe hat haben sind sein paragraph paragraf artikel gesetz recht""".split())


def section_candidates(text: str) -> list[str]:
    """Numbers that could be a § / Art / Rz, in order of appearance (years are dropped)."""
    out: list[str] = []
    for m in RE_NUM.finditer(text):
        v = m.group(2).lower()
        if re.fullmatch(r"(19|20)\d{2}", v) and not m.group(1):
            continue
        if v not in out:
            out.append(v)
    return out[:20]


def keywords(text: str) -> str:
    words = [w for w in re.findall(r"[\wäöüÄÖÜß§-]+", text) if w.lower() not in STOP and not w.isdigit()]
    return " ".join(words) or text.strip()


# ====================================================================== request
def build_request(text: str, context: dict | None, laws: list[LawInfo]) -> tuple[dict, dict, list[str]]:
    ctx = {k: v for k, v in (context or {}).items() if v}
    state: dict = {"anfrage": text}
    if ctx:
        state["kontext"] = ctx
    secs = section_candidates(text)
    q: dict = {
        "art": {"type": "choice",
                "instructions": "Welche Art von Rechtsdokument sucht der Nutzer mit `anfrage` "
                                "(österreichisches Recht, EU-Recht, Steuerrecht)?",
                "criteria": KINDS},
        "gesetz": {"type": "choice",
                   "instructions": "Auf welches Gesetz bzw. welchen Rechtsakt bezieht sich `anfrage` "
                                   "(ausdrücklich oder über das Thema)?",
                   "criteria": {x.key: x.description() for x in laws}},
        "gesetz_genannt": {"type": "noul",
                           "instructions": "Ist das Thema von `anfrage` hauptsächlich in einem einzigen Gesetz, "
                                           "einer BMF-Richtlinie oder einem EU-Rechtsakt geregelt – egal ob das "
                                           "Gesetz genannt wird oder nicht?",
                           "criteria": {"true": {"regel": "Ein Gesetz regelt das Thema im Kern; der Name muss "
                                                          "nicht vorkommen.",
                                                 "beispiele": ["Diebstahl (StGB)", "Notwehr (StGB)",
                                                               "Kündigungsschutz Mieter (MRG)",
                                                               "Einwilligung Datenverarbeitung (DSGVO)",
                                                               "Gleichheitssatz (B-VG)"]},
                                        "false": {"regel": "Das Thema verteilt sich auf viele Gesetze oder auf "
                                                           "Landesrecht, oder es geht nur um ein Gericht/eine "
                                                           "Entscheidung ohne Gesetzesbezug.",
                                                  "beispiele": ["Hundehaltung im Gemeindebau",
                                                                "Photovoltaik Förderung", "VwGH Parkstrafe"]}}},
        "gericht": {"type": "choice",
                    "instructions": "Welches Gericht bzw. welche Behörde ist in `anfrage` gemeint?",
                    "criteria": {k: v[0] for k, v in COURTS.items()}},
        "gericht_genannt": {"type": "noul",
                            "instructions": "Nennt oder meint `anfrage` ein bestimmtes Gericht oder eine Behörde?"},
        "rechtsprechung": {"type": "noul",
                           "instructions": "Sucht der Nutzer mit `anfrage` Rechtsprechung (Urteile, "
                                           "Entscheidungen, Judikatur) statt des Gesetzestexts?"},
    }
    if secs:
        q["paragraph"] = {"type": "choice",
                          "instructions": "Welche dieser Zahlen in `anfrage` ist die Nummer des gesuchten "
                                          "Paragraphen, Artikels oder der Randzahl?",
                          "criteria": {**{s: None for s in secs},
                                       NONE: "Keine der Zahlen ist eine Paragraphen-/Artikelnummer."}}
    if ctx.get("offenes_dokument"):
        q["kontext_bezug"] = {"type": "noul",
                              "instructions": "Bezieht sich `anfrage` auf das gerade geöffnete Dokument "
                                              "`kontext.offenes_dokument` (z. B. nur eine Nummer oder 'hier')?"}
    return state, q, secs


# ====================================================================== result
@dataclass
class Candidate:
    query: Query
    p: float
    kind: str


@dataclass
class JevResult:
    route: str                                   # open | list | fulltext
    candidates: list[Candidate] = field(default_factory=list)
    model: str | None = None
    latency_ms: float = 0.0
    cached: bool = False

    @property
    def best(self) -> Candidate | None:
        return self.candidates[0] if self.candidates else None

    @property
    def summary(self) -> str:
        b = self.best
        if not b:
            return "Jev: nichts erkannt"
        return f"Jev: {KIND_LABEL.get(b.kind, b.kind)} {b.query.label()} · {b.p:.2f}"


def _law_query(info: LawInfo, section: str | None) -> Query | None:
    if info.source == "eu":
        hit = eurlex.lookup_name(info.key) or eurlex.lookup_name(eurlex._nkey(info.key))
        if not hit:
            return None
        celex, label = hit
        badge = "EU-Vtr" if celex[:1] == "1" else eurlex.kind_of(celex)
        return Query(Kind.EU, law=label, celex=celex, section=section, section_type="Artikel", badge=badge)
    if info.source == "findok":
        return Query(Kind.FINDOK, law=info.key, section=section)
    if section:
        from .query import ARTIKEL_LAWS
        typ = "Artikel" if info.key.lower() in ARTIKEL_LAWS else "Paragraph"
        return Query(Kind.NORM, law=info.key, section=section, section_type=typ)
    return Query(Kind.LAW, law=info.key)


def compose(kind: str, law: LawInfo | None, section: str | None, court: str | None, text: str) -> Query:
    """Turn one combination of answers into a precise Query (falls back to full text)."""
    kw = keywords(text)
    app = COURTS[court][1] if court else None
    if kind in ("entscheidung", "rechtssatz"):
        if app in ("EuGH", "EuG"):
            return Query(Kind.EU, text=kw, court="C", badge="EuGH")
        if app == "BFG":
            return Query(Kind.FINDOK, text=kw, court="BFG")
        norm = None
        if law and law.source == "ris":
            norm = f"{section} {law.key}" if section else law.key
        return Query(Kind.DECISION, court=app or "Justiz", text=norm or kw)
    if kind == "eugh":
        extra = f"{law.key} " if law and law.source == "eu" else ""
        return Query(Kind.EU, text=(extra + kw).strip(), court="C", badge="EuGH")
    if kind == "bfg" or (kind == "findok_richtlinie" and not (law and law.source == "findok")):
        return Query(Kind.FINDOK, text=kw, court="BFG" if kind == "bfg" else "BMF")
    if kind == "regierungsvorlage":
        return Query(Kind.REGV, text=kw)
    if kind == "eu_rechtsakt" and not (law and law.source == "eu"):
        return Query(Kind.EU, text=kw, badge="EU")
    if kind in ("norm", "gesetz", "findok_richtlinie", "eu_rechtsakt") and law:
        q = _law_query(law, section if kind != "gesetz" else None)
        if q:
            return q
    return Query(Kind.SEARCH, text=kw)


def interpret(text: str, answers: dict, laws: list[LawInfo], secs: list[str],
              context: dict | None = None, top: int = 3) -> JevResult:
    """Pure: answers (plain dicts) -> ranked candidates + route. Tested offline."""
    def choice(name: str) -> dict[str, float]:
        a = answers.get(name) or {}
        return dict(sorted((a.get("probabilities") or {}).items(), key=lambda kv: -kv[1]))

    def noul(name: str, default: float = 0.0) -> float:
        a = answers.get(name)
        return float(a["noul"]) if a and a.get("noul") is not None else default

    kinds = choice("art")
    law_p = choice("gesetz")
    court_p = choice("gericht")
    sec_p = choice("paragraph")
    law_named = noul("gesetz_genannt")
    court_named = noul("gericht_genannt")
    caselaw = noul("rechtsprechung")
    ctx_ref = noul("kontext_bezug")
    open_law = (context or {}).get("offenes_gesetz")
    by_key = {x.key: x for x in laws}

    # law options: only when the companion Noul (or the open document) says a law is meant
    law_opts: list[tuple[LawInfo | None, float]] = []
    if ctx_ref >= YES and open_law:
        info = by_key.get(open_law) or BY_KEY.get(open_law) or LawInfo(open_law, open_law, "kontext")
        law_opts.append((info, ctx_ref))
    # companion Noul bands: yes -> trust the Choice; unsure -> only a very peaked Choice, and
    # capped below OPEN_AT so it is offered, not opened; no -> no law
    for k, p in list(law_p.items())[:2]:
        if k not in by_key or any(o[0] is not None and o[0].key == k for o in law_opts):
            continue
        if law_named >= YES:
            law_opts.append((by_key[k], p))
        elif law_named >= NO and p >= 0.9:
            law_opts.append((by_key[k], min(p, OPEN_AT - 0.01)))
    if not law_opts:
        law_opts = [(None, 1 - law_named if law_named < NO else 0.5)]

    sec_opts: list[tuple[str | None, float]] = []
    for s, p in list(sec_p.items())[:2]:
        sec_opts.append((None if s == NONE else s, p))
    if not sec_opts:
        sec_opts = [(None, 1.0)]

    court = None
    court_conf = 1.0
    if court_p and court_named >= 0.5:
        court, court_conf = next(iter(court_p.items()))
        court_conf = min(court_conf, court_named)

    # several kinds can lead to the same query (norm without § == gesetz): their probability
    # mass adds up; the other judgements (law, §, court) cap it (least certain judgement)
    mass: dict[str, float] = {}
    caps: dict[str, float] = {}
    best_kind: dict[str, tuple[float, str, Query]] = {}
    for (kind, pk), (law, pl), (sec, ps) in product(list(kinds.items())[:4], law_opts, sec_opts):
        k = kind
        if k == "norm" and caselaw >= YES:
            k = "entscheidung"
        needs_law = k in ("norm", "gesetz")
        needs_sec = k == "norm"
        parts = [pk]
        if needs_law or (law and k in ("entscheidung", "rechtssatz", "findok_richtlinie", "eu_rechtsakt")):
            parts.append(pl)
        if needs_sec:
            parts.append(ps)
        if k in ("entscheidung", "rechtssatz") and court:
            parts.append(court_conf)
        q = compose(k, law, sec if needs_sec or k in ("entscheidung", "rechtssatz") else None,
                    court if k in ("entscheidung", "rechtssatz") else None, text)
        key = q.label() + "|" + str(law.key if law else "") + "|" + str(sec)
        other = min(parts[1:]) if len(parts) > 1 else 1.0
        if k == "norm" and not q.section and q.kind is not Kind.SEARCH:
            # a provision is wanted but no number was given: offer the law (+ full text),
            # don't silently open its table of contents
            other = min(other, OPEN_AT - 0.01)
        mass[key] = mass.get(key, 0.0) + pk
        caps[key] = min(caps.get(key, 1.0), other)
        if key not in best_kind or best_kind[key][0] < pk:
            best_kind[key] = (pk, k, q)
    cands: dict[str, Candidate] = {}
    for key, m in mass.items():
        _, k, q = best_kind[key]
        p = min(m, caps[key])
        lab = q.label()
        if lab not in cands or cands[lab].p < p:
            cands[lab] = Candidate(q, round(p, 4), k)
    ranked = sorted(cands.values(), key=lambda c: -c.p)[:top]
    if not ranked:
        return JevResult("fulltext")
    best = ranked[0]
    if best.query.kind is Kind.SEARCH:
        route = "fulltext"
    elif best.p >= OPEN_AT:
        route = "open"
    elif best.p >= LIST_AT:
        route = "list"
    else:
        route = "fulltext"
    for c in ranked:
        c.query.note = f"{KIND_LABEL.get(c.kind, c.kind)} {c.query.label()} · Jev {c.p:.2f}"
    return JevResult(route, ranked)


# ====================================================================== client
KEY_SETTING = "typesafe_api_key"

class Interpreter:
    """Same role as llm.Interpreter, but returns a JevResult (ranked Query candidates)."""

    name = "Jev"

    def __init__(self, store=None, model: str = MODEL, timeout: float = TIMEOUT) -> None:
        self.store = store
        # key from the settings dialog (setting "typesafe_api_key") wins over the environment
        stored = (store.setting(KEY_SETTING) or "").strip() if store is not None else ""
        self.api_key = stored or (os.environ.get("TYPESAFE_API_KEY") or "").strip()
        self.model = model
        self.timeout = timeout
        self.error: str | None = None
        self.error_last: str | None = None       # last transient failure (timeout, network)
        self._client = None
        try:
            import typesafe_sdk  # noqa: F401
        except ImportError:
            self.error = "Paket 'typesafe-sdk' fehlt (uv sync --extra jev)"
            return
        if not self.api_key:
            self.error = "kein API-Key (Einstellungen oder TYPESAFE_API_KEY)"

    @property
    def available(self) -> bool:
        return self.error is None

    def _get_client(self):
        if self._client is None:
            from typesafe_sdk import AsyncTypeSafeClient, RetryPolicy
            # no retries: the budget is a quick-search keystroke, a miss falls back to full text
            self._client = AsyncTypeSafeClient(api_key=self.api_key, model=self.model, timeout=self.timeout,
                                               retry=RetryPolicy(max_retries=0))
        return self._client

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _ask(self, state: dict, questions: dict) -> tuple[dict, str | None]:
        """One System One request -> ({question id: plain answer dict}, model id)."""
        resp = await self._get_client().system_one(state=state, questions=questions)
        out = {}
        for k, a in resp.answers.items():
            d = a.model_dump() if hasattr(a, "model_dump") else dict(a)
            out[k] = {x: d.get(x) for x in ("type", "choice", "probabilities", "confidence", "noul")}
        return out, getattr(resp, "model", None)

    def _cache_key(self, state: dict, questions: dict) -> str:
        raw = json.dumps([self.model, state, questions], sort_keys=True, ensure_ascii=False)
        return "jev:" + hashlib.sha1(raw.encode()).hexdigest()

    async def interpret(self, text: str, context: dict | None = None,
                        extra_laws: list[LawInfo] | None = None) -> JevResult | None:
        if not self.available:
            return None
        ctx = context or {}
        ctx_keys = [k for k in [ctx.get("offenes_gesetz"), *(ctx.get("griffband") or []),
                                *(ctx.get("zuletzt_gesetze") or [])] if k]
        laws = law_candidates(text, extra_laws, ctx_keys)
        state, questions, secs = build_request(text, ctx, laws)
        key = self._cache_key(state, questions)
        cached = self.store.cache_get_json(key, CACHE_AGE) if self.store else None
        t0 = time.perf_counter()
        model = None
        if cached is not None:
            answers, model = cached["answers"], cached.get("model")
        else:
            try:
                answers, model = await asyncio.wait_for(self._ask(state, questions), self.timeout + 0.5)
            except asyncio.TimeoutError:
                self.error_last = f"Jev: keine Antwort in {self.timeout:.1f} s"
                return None
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001 – SDK errors: auth, rate limit, network
                name = e.__class__.__name__
                if "Authentication" in name:
                    self.error = "API-Key ungültig"
                self.error_last = f"Jev: {name}"
                return None
            if self.store:
                self.store.cache_put_json(key, {"answers": answers, "model": model})
        res = interpret(text, answers, laws, secs, ctx)
        res.model = model
        res.latency_ms = (time.perf_counter() - t0) * 1000
        res.cached = cached is not None
        return res
