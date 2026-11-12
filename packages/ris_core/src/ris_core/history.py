"""Amendments of a § (BGBl), its versions (Fassungen), diffs, case law citing it, watchlist.

Data (RIS OGD, BrKons):
* every § document has ``Kundmachungsorgan`` = Stammfundstelle + last amendment, e.g.
  ``JGS Nr. 946/1811 zuletzt geändert durch BGBl. I Nr. 110/2025`` and its
  ``Inkrafttretensdatum`` (in force of *this* version);
* a BrKons search for one § **without** ``Fassung.FassungVom`` returns every version the
  RIS has (§ 33 EStG 1988: 77), each with its own Kundmachungsorgan, Inkraft- and
  Außerkrafttretensdatum – that list is the history ("Fassung gültig von–bis, geändert durch …").
"""

from __future__ import annotations

import asyncio
import difflib
import json
import re
import time
from dataclasses import dataclass, field

from .api import RisError, parse_brkons
from .models import Document, Hit, Kind
from .xmlparse import law_blocks

HISTORY_MAX_AGE = 24 * 3600
JUD_MAX_AGE = 24 * 3600
WATCH_INTERVAL = 6 * 3600

# ---------------------------------------------------------------------- Kundmachungsorgan
_ORGAN = r"(BGBl\.?|JGS|RGBl\.?|StGBl\.?|dRGBl\.?|GBlÖ|GBl\.?\s*Ö\.?|LGBl\.?)"
RE_REF = re.compile(_ORGAN + r"\s*(I{1,3}|[123])?\s*(?:Nr\.?|S\.)?\s*(\d+)\s*/\s*(\d{4})", re.I)
RE_LAST = re.compile(r"zuletzt\s+geändert\s+durch\s+(.+)$", re.I | re.S)


@dataclass
class GRef:
    """One Gesetzblatt reference."""

    organ: str          # "BGBl.", "JGS", "RGBl.", …
    teil: str           # "I" | "II" | "III" | ""
    nr: str
    jahr: str

    @property
    def label(self) -> str:
        teil = f" {self.teil}" if self.teil else ""
        return f"{self.organ}{teil} Nr. {self.nr}/{self.jahr}"

    @property
    def query(self) -> str | None:
        """Quick-search input that opens it (only BGBl is in the RIS as a document)."""
        if not self.organ.lower().startswith("bgbl"):
            return None
        teil = f" {self.teil.lower()}" if self.teil else ""
        return f"bgbl{teil} {self.nr}/{self.jahr}"

    @property
    def cite(self) -> str:
        """Short citation style: 'BGBl I 2018/32', 'BGBl 1992/275'."""
        organ = self.organ.rstrip(".")
        teil = f" {self.teil}" if self.teil else ""
        return f"{organ}{teil} {self.jahr}/{self.nr}"


@dataclass
class Kundmachung:
    stamm: GRef | None
    last: GRef | None           # None: unchanged since the Stammfassung
    raw: str = ""


def _ref(m: re.Match) -> GRef:
    organ = m.group(1).replace(" ", "")
    if not organ.endswith(".") and organ.lower() in ("bgbl", "rgbl", "stgbl", "drgbl", "lgbl"):
        organ += "."
    organ = {"bgbl.": "BGBl.", "rgbl.": "RGBl.", "stgbl.": "StGBl.", "drgbl.": "dRGBl.",
             "jgs": "JGS", "lgbl.": "LGBl."}.get(organ.lower(), organ)
    teil = (m.group(2) or "").upper()
    teil = {"1": "I", "2": "II", "3": "III"}.get(teil, teil)
    return GRef(organ, teil, str(int(m.group(3))), m.group(4))


def parse_kundmachung(text: str) -> Kundmachung | None:
    """'BGBl. Nr. 400/1988 zuletzt geändert durch BGBl. I Nr. 163/2022' -> stamm + last."""
    text = re.sub(r"\s+", " ", text or "").strip()
    if not text:
        return None
    last = None
    head = text
    if m := RE_LAST.search(text):
        head = text[:m.start()]
        refs = list(RE_REF.finditer(m.group(1)))
        if refs:
            last = _ref(refs[-1])
    sm = RE_REF.search(head)
    stamm = _ref(sm) if sm else None
    if stamm is None and last is None:
        return None
    return Kundmachung(stamm, last, text)


def german(iso: str | None) -> str:
    if iso and (m := re.match(r"(\d{4})-(\d{2})-(\d{2})", iso)):
        return f"{m.group(3)}.{m.group(2)}.{m.group(1)}"
    return iso or ""


def change_line(k: Kundmachung, in_force: str | None) -> str:
    """'geändert durch BGBl. I Nr. 110/2025 (in Kraft 01.01.2026)'."""
    when = f" (in Kraft {german(in_force) if '-' in (in_force or '') else in_force})" if in_force else ""
    if k.last:
        return f"geändert durch {k.last.label}{when}"
    if k.stamm:
        return f"Stammfassung {k.stamm.label}{when}"
    return k.raw


def _norm_meta(doc: Document) -> tuple[str, str | None]:
    """(Kundmachungsorgan, in force) of a § document (XML meta, else search meta)."""
    meta = (doc.hit.meta if doc.hit else {}) or {}
    kund = meta.get("Kundmachung") or meta.get("kundmachung") or ""
    in_force = meta.get("In Kraft seit") or (doc.hit.date if doc.hit else None)
    return kund, in_force


def norm_info(doc: Document) -> dict:
    kund, in_force = _norm_meta(doc)
    k = parse_kundmachung(kund)
    meta = (doc.hit.meta if doc.hit else {}) or {}
    return dict(kundmachung=kund, in_force=in_force, out_of_force=meta.get("Außer Kraft"),
                beachte=meta.get("Beachte"),
                stamm=_ser_ref(k.stamm) if k else None, last=_ser_ref(k.last) if k else None,
                text=change_line(k, in_force) if k else None)


def _ser_ref(r: GRef | None) -> dict | None:
    if r is None:
        return None
    return dict(organ=r.organ, teil=r.teil, nr=r.nr, jahr=r.jahr, label=r.label, query=r.query, cite=r.cite)


def changed_of(doc: Document) -> dict | None:
    """For Doc serialisation: {'stamm', 'last', 'in_force', 'text'} or None."""
    if not doc.hit or doc.kind is not Kind.NORM:
        return None
    kund, in_force = _norm_meta(doc)
    k = parse_kundmachung(kund)
    if not k:
        return None
    return dict(stamm=_ser_ref(k.stamm), last=_ser_ref(k.last), in_force=german(in_force) if in_force else "",
                text=change_line(k, in_force))


def citation(doc: Document) -> str:
    """'§ 879 ABGB idF BGBl I 2018/32' · 'OGH 10.09.2024, 4Ob144/24s' · title otherwise."""
    h = doc.hit
    if h and doc.kind is Kind.NORM and h.section:
        base = f"{h.section} {h.abbr or ''}".strip()
        kund, _ = _norm_meta(doc)
        k = parse_kundmachung(kund)
        if k and k.last:
            return f"{base} idF {k.last.cite}"
        return base
    if h and doc.kind is Kind.DECISION and h.gz:
        court = h.meta.get("gericht") or (h.title.split(" ")[0] if h.title else "")
        date = german(h.date) if h.date else ""
        rs = f" ({h.meta['rechtssaetze'][0]})" if h.doc_type == "Rechtssatz" and h.meta.get("rechtssaetze") else ""
        return f"{court} {date}, {h.gz}{rs}".replace("  ", " ").strip(" ,")
    return doc.title


def change_hits(doc: Document) -> list[Hit]:
    """Reference entries for a §: 'geändert durch BGBl …' (→ BGBl) and the history."""
    out: list[Hit] = []
    if doc.kind is not Kind.NORM or not doc.hit:
        return out
    kund, in_force = _norm_meta(doc)
    k = parse_kundmachung(kund)
    when = f"in Kraft {german(in_force)}" if in_force else ""
    if k and k.last and k.last.query:
        out.append(Hit(f"q:{k.last.query}", Kind.BGBL, f"geändert durch {k.last.label}",
                       " · ".join(x for x in (when, "letzte Änderung dieses §") if x),
                       meta={"query": k.last.query, "badge": "BGBl"}))
    elif k and k.stamm:
        out.append(Hit(f"q:{k.stamm.query or k.stamm.label}", Kind.BGBL, f"Stammfassung {k.stamm.label}",
                       " · ".join(x for x in (when, "seither unverändert") if x),
                       meta={"query": k.stamm.query, "badge": "BGBl"} if k.stamm.query else {"badge": "BGBl"}))
    out.append(Hit(f"hist:{doc.doc_id}", Kind.NORM, "Fassungen dieses §", "alle Fassungen mit Änderungs-BGBl · aufklappen",
                   meta={"history": doc.doc_id, "badge": "Fassung"}))
    return out


# ---------------------------------------------------------------------- versions
@dataclass
class NormVersion:
    doc_id: str
    section: str
    valid_from: str                     # ISO date
    valid_to: str | None                # ISO date, None = in force
    kundmachung: str
    change: dict | None                 # the GRef that made this version (last, else stamm)
    xml_url: str | None
    web_url: str | None
    current: bool = False               # the version in force today (or the one being read)
    never: bool = False                 # außer Kraft before in Kraft (superseded the same day)
    future: bool = False                # in force only from a later date
    hit: dict = field(default_factory=dict)

    def span(self) -> str:
        """'30.07.2026 – 31.12.2026', '01.07.1992 – heute' (only the version in force today
        is open-ended "– heute"), 'ab 01.01.2027' for a future version."""
        if self.future and not self.valid_to:
            return f"ab {german(self.valid_from)}"
        if not self.valid_to:
            return f"{german(self.valid_from)} – heute" if self.current else f"ab {german(self.valid_from)}"
        return f"{german(self.valid_from)} – {german(self.valid_to)}"

    def label(self) -> str:
        by = (self.change or {}).get("label") or self.kundmachung
        what = "geändert durch" if "zuletzt geändert" in self.kundmachung else "Stammfassung"
        tag = "  (nie in Kraft)" if self.never else "  (künftig)" if self.future else "  (geltend)" if self.current else ""
        return f"{self.span()}  {what} {by}{tag}"


def versions_from_hits(hits: list[Hit], section: str, current_doc: str | None = None,
                       today: str | None = None) -> list[NormVersion]:
    out: list[NormVersion] = []
    for h in hits:
        if (h.section or "").strip() != section.strip():
            continue
        kund = h.meta.get("kundmachung", "")
        k = parse_kundmachung(kund)
        ref = (k.last or k.stamm) if k else None
        to = h.meta.get("ausser_kraft")
        hit = dict(doc_id=h.doc_id, kind="norm", title=h.title, subtitle=h.subtitle, xml_url=h.xml_url,
                   web_url=h.web_url, gesetzesnummer=h.gesetzesnummer, abbr=h.abbr, section=h.section,
                   section_num=h.section_num, date=h.date,
                   meta={"kundmachung": kund, "In Kraft seit": h.date, "Außer Kraft": to})
        out.append(NormVersion(h.doc_id, h.section or section, h.date or "", to, kund,
                               _ser_ref(ref), h.xml_url, h.web_url, never=bool(to and h.date and to < h.date),
                               hit=hit))
    out.sort(key=lambda v: (v.valid_from, v.valid_to or "9999", v.doc_id))
    now = today or time.strftime("%Y-%m-%d")
    for v in out:
        v.future = v.valid_from > now
        v.current = not v.never and v.valid_from <= now and (not v.valid_to or v.valid_to >= now)
    if current_doc and any(v.doc_id == current_doc for v in out) and not any(
            v.current and v.doc_id == current_doc for v in out):
        pass                                 # reading an old/future version: today's stays marked
    return out


async def norm_history(nav, doc: Document, refresh: bool = False) -> list[NormVersion]:
    h = doc.hit
    if not h or not h.gesetzesnummer or not h.section:
        return []
    key = f"hist:{h.gesetzesnummer}:{h.section}"
    data = None if refresh else nav.store.cache_get_json(key, max_age=HISTORY_MAX_AGE)
    if data is None:
        num = re.match(r"\d*", h.section_num or re.sub(r"\D", "", h.section) or "").group() or (h.section_num or "")
        typ = "Artikel" if h.section.startswith("Art") else ("Anlage" if h.section.startswith("Anl") else "Paragraph")
        hits = await nav.ris.norm_versions(h.gesetzesnummer, num, typ)
        data = [dict(doc_id=x.doc_id, section=x.section, date=x.date, xml_url=x.xml_url, web_url=x.web_url,
                     title=x.title, abbr=x.abbr, gesetzesnummer=x.gesetzesnummer, section_num=x.section_num,
                     kundmachung=x.meta.get("kundmachung"), ausser_kraft=x.meta.get("ausser_kraft"))
                for x in hits]
        nav.store.cache_put_json(key, data)
    hits = [Hit(d["doc_id"], Kind.NORM, d.get("title") or "", d.get("section") or "", xml_url=d.get("xml_url"),
                web_url=d.get("web_url"), gesetzesnummer=d.get("gesetzesnummer"), abbr=d.get("abbr"),
                section=d.get("section"), section_num=d.get("section_num"), date=d.get("date"),
                meta={"kundmachung": d.get("kundmachung") or "", "ausser_kraft": d.get("ausser_kraft")})
            for d in data]
    return versions_from_hits(hits, h.section, doc.doc_id)


async def version_document(nav, hit: Hit) -> Document:
    """One version of a § (XML of that Fassung)."""
    url = hit.xml_url or f"https://ris.bka.gv.at/Dokumente/Bundesnormen/{hit.doc_id}/{hit.doc_id}.xml"
    xml = await nav._xml(hit.doc_id, url)
    blocks, meta, heading = law_blocks(xml)
    hit.meta = dict(hit.meta or {}, **meta)
    to = hit.meta.get("Außer Kraft") or hit.meta.get("ausser_kraft")
    span = f"{german(hit.date)} – {german(to) if to else 'heute'}"
    return Document(hit.doc_id, Kind.NORM, f"{hit.section} {hit.abbr or ''}".strip() + f" · Fassung {span}",
                    blocks, hit, heading, [("Fassung", span)])


async def document_by_id(nav, doc_id: str) -> Document:
    xml = await nav._xml(doc_id, f"https://ris.bka.gv.at/Dokumente/Bundesnormen/{doc_id}/{doc_id}.xml")
    blocks, meta, heading = law_blocks(xml)
    hit = Hit(doc_id, Kind.NORM, "", "", meta=meta)
    return Document(doc_id, Kind.NORM, doc_id, blocks, hit, heading)


# ---------------------------------------------------------------------- diff
# Tokens: a paragraph number "(3)" / "(3a)" is one token (renumbered → struck as a whole),
# then words, runs of blanks, single punctuation.
_TOKEN = re.compile(r"\(\w{1,4}\)|\s+|\w+|[^\w\s]")
_WORD = re.compile(r"\w+")
SEP = "\x00"  # paragraph boundary inside a group of joined paragraphs


def _tokens(texts: list[str]) -> list[str]:
    out: list[str] = []
    for k, t in enumerate(texts):
        if k:
            out.append(SEP)
        out += _TOKEN.findall(t)
    return out


def _opcodes(ta: list[str], tb: list[str]) -> list[tuple[str, int, int, int, int]]:
    """Token diff with a semantic cleanup: an unchanged stretch between two changes that is only
    blanks / punctuation, or tiny next to both changes, is folded into one replacement – so a
    rewritten phrase reads as one struck phrase followed by one new phrase instead of
    alternating word by word. Paragraph boundaries (SEP) are never folded."""
    ops = [list(o) for o in difflib.SequenceMatcher(None, ta, tb, autojunk=False).get_opcodes()]

    def size(o) -> int:
        return max(len("".join(ta[o[1]:o[2]]).strip()), len("".join(tb[o[3]:o[4]]).strip()))

    changed = True
    while changed:
        changed = False
        for k in range(1, len(ops) - 1):
            prev, eq, nxt = ops[k - 1], ops[k], ops[k + 1]
            if eq[0] != "equal" or prev[0] == "equal" or nxt[0] == "equal":
                continue
            toks = ta[eq[1]:eq[2]]
            if SEP in toks:
                continue
            text = "".join(toks).strip()
            if _WORD.search(text) and 2 * len(text) >= min(size(prev), size(nxt)):
                continue
            ops[k - 1:k + 2] = [["replace", prev[1], nxt[2], prev[3], nxt[4]]]
            changed = True
            break
    return [tuple(o) for o in ops]  # type: ignore[misc]


def _wlist(text: str) -> list[str]:
    return _WORD.findall(text.lower())


def _matched(x: list[str], y: list[str]) -> int:
    """Number of words of x and y that line up (in order)."""
    if not x or not y:
        return 0
    return sum(b.size for b in difflib.SequenceMatcher(None, x, y, autojunk=False).get_matching_blocks())


def _related(m: int, x: int, y: int) -> bool:
    """Two paragraphs with x and y words and m words in common belong together: at least half of
    the shorter one recurs, and the overlap is not negligible next to the longer one."""
    if x == 0 or y == 0:
        return x == y
    return m >= 0.5 * min(x, y) and m >= 0.2 * max(x, y)


MERGE_MAX = 3  # at most 3 old paragraphs merge into one new one (or one splits into 3)


def _group_range(old: list[str], new: list[str]) -> list[tuple[list[int], list[int]]]:
    """Order-preserving grouping of the changed paragraphs that maximises the words they share:
    1:1 pairs, paragraphs merged (k old → 1 new) or split (1 old → k new), the rest removed
    ([i], []) or added ([], [j])."""
    n, m = len(old), len(new)
    wo, wn = [_wlist(t) for t in old], [_wlist(t) for t in new]
    cache: dict = {}

    def gain(i: int, k: int, j: int, l: int) -> int:  # noqa: E741
        """Shared words of old[i:i+k] ↔ new[j:j+l], or -1 when they do not belong together."""
        key = (i, k, j, l)
        if key in cache:
            return cache[key]
        xs, ys = wo[i:i + k], wn[j:j + l]
        x, y = sum(xs, []), sum(ys, [])
        g = _matched(x, y)
        ok = _related(g, len(x), len(y))
        if ok and (k > 1 or l > 1):  # most of every merged / split part recurs on the other side
            single = y if k > 1 else x
            ok = all(p and _matched(p, single) >= 0.5 * len(p) for p in (xs if k > 1 else ys))
        cache[key] = g if ok else -1
        return cache[key]

    best = [[0] * (m + 1) for _ in range(n + 1)]
    moves = [(1, 1)] + [(k, 1) for k in range(2, MERGE_MAX + 1)] + [(1, l) for l in range(2, MERGE_MAX + 1)]
    for i in range(n, -1, -1):
        for j in range(m, -1, -1):
            if i == n and j == m:
                continue
            b = max(best[i + 1][j] if i < n else -1, best[i][j + 1] if j < m else -1)
            for k, l in moves:  # noqa: E741
                if i + k <= n and j + l <= m and (g := gain(i, k, j, l)) >= 0:
                    b = max(b, g + best[i + k][j + l])
            best[i][j] = b
    out: list[tuple[list[int], list[int]]] = []
    i = j = 0
    while i < n or j < m:
        for k, l in moves:  # noqa: E741  (1:1 before merges on a tie)
            if i + k <= n and j + l <= m and (g := gain(i, k, j, l)) >= 0 and best[i][j] == g + best[i + k][j + l]:
                out.append((list(range(i, i + k)), list(range(j, j + l))))
                i, j = i + k, j + l
                break
        else:
            if i < n and best[i][j] == best[i + 1][j]:
                out.append(([i], []))
                i += 1
            else:
                out.append(([], [j]))
                j += 1
    return out


def align_groups(a: list, b: list) -> list[tuple[list[int], list[int]]]:
    """Paragraph alignment old → new as groups (old indices, new indices): unchanged paragraphs
    pair up exactly, changed ones by shared words (also merged / split), the rest is removed
    ([i], []) or added ([], [j])."""
    key = lambda blk: " ".join(blk.text.split())  # noqa: E731
    ka, kb = [key(x) for x in a], [key(x) for x in b]
    sm = difflib.SequenceMatcher(None, ka, kb, autojunk=False)
    out: list[tuple[list[int], list[int]]] = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            out += [([i1 + k], [j1 + k]) for k in range(i2 - i1)]
            continue
        for xs, ys in _group_range(ka[i1:i2], kb[j1:j2]):
            out.append(([i1 + x for x in xs], [j1 + y for y in ys]))
    return out


def align_blocks(a: list, b: list) -> list[tuple]:
    """align_groups as rows (old, new): an index, None, or a tuple of indices (merge / split)."""
    one = lambda xs: None if not xs else xs[0] if len(xs) == 1 else tuple(xs)  # noqa: E731
    return [(one(xs), one(ys)) for xs, ys in align_groups(a, b)]


def _count(text: str) -> int:
    return len(_WORD.findall(text))


def diff_docs(a: Document, b: Document) -> dict:
    """Markup a → b: paragraphs aligned like the side-by-side view, a word diff inside each
    group. Blocks of the result carry segments ('=', '-', '+'); within a change the struck old
    words come first, then the new ones."""
    blocks: list[dict] = []
    added = removed = 0
    for xs, ys in align_groups(a.blocks, b.blocks):
        if not ys:
            for i in xs:
                blk = a.blocks[i]
                blocks.append({"style": blk.style, "segs": [{"op": "-", "text": blk.text}]})
                removed += _count(blk.text)
            continue
        if not xs:
            for j in ys:
                blk = b.blocks[j]
                blocks.append({"style": blk.style, "segs": [{"op": "+", "text": blk.text}]})
                added += _count(blk.text)
            continue
        ta = _tokens([a.blocks[i].text for i in xs])
        tb = _tokens([b.blocks[j].text for j in ys])
        styles = iter(b.blocks[j].style for j in ys)
        cur: list[dict] = []

        def push(op: str, text: str) -> None:
            if cur and cur[-1]["op"] == op:
                cur[-1]["text"] += text
            else:
                cur.append({"op": op, "text": text})

        def flush() -> None:
            nonlocal cur
            blocks.append({"style": next(styles), "segs": cur})
            cur = []

        for tag, i1, i2, j1, j2 in _opcodes(ta, tb):
            if tag == "equal":
                for t in tb[j1:j2]:
                    flush() if t == SEP else push("=", t)
                continue
            gone = "".join(" " if t == SEP else t for t in ta[i1:i2])
            if gone.strip():
                push("-", gone)
                removed += _count(gone)
            for t in tb[j1:j2]:
                if t == SEP:
                    flush()
                else:
                    push("+", t)
                    added += _count(t)
        flush()
    return dict(blocks=blocks, added=added, removed=removed, a=a.doc_id, b=b.doc_id,
                a_title=a.title, b_title=b.title)


def _pair_marks(old: str, new: str) -> tuple[list[dict], list[dict]]:
    """Word diff inside one paragraph pair: removed spans of old, added spans of new."""
    ta, tb = _TOKEN.findall(old), _TOKEN.findall(new)
    pa, pb = [0], [0]
    for t in ta:
        pa.append(pa[-1] + len(t))
    for t in tb:
        pb.append(pb[-1] + len(t))
    ml, mr = [], []
    for tag, i1, i2, j1, j2 in _opcodes(ta, tb):
        if tag == "equal":
            continue
        if i2 > i1 and "".join(ta[i1:i2]).strip():
            ml.append(dict(start=pa[i1], end=pa[i2], op="-"))
        if j2 > j1 and "".join(tb[j1:j2]).strip():
            mr.append(dict(start=pb[j1], end=pb[j2], op="+"))

    def trim(ms: list[dict], text: str) -> list[dict]:  # no marked blanks at the edges
        out = []
        for m in ms:
            s, e = m["start"], m["end"]
            while s < e and text[s].isspace():
                s += 1
            while e > s and text[e - 1].isspace():
                e -= 1
            if s < e:
                out.append(dict(m, start=s, end=e))
        return out
    return trim(ml, old), trim(mr, new)


def _joined(blocks: list, idx: list[int]):
    """One block for a group: merged paragraphs keep their own lines ('\\n')."""
    from .models import Block
    if len(idx) == 1:
        return blocks[idx[0]]
    first = blocks[idx[0]]
    return Block(first.style, "\n".join(blocks[i].text for i in idx), first.indent)


def side_by_side(a: Document, b: Document) -> dict:
    """Paragraph-aligned comparison a (old, left) ↔ b (new, right): rows with the old and the
    new block (None where a paragraph was added / removed; paragraphs merged or split in the
    new version share one row, joined line by line) and the changed spans of each side (code
    points)."""
    rows = []
    for xs, ys in align_groups(a.blocks, b.blocks):
        # an added / removed run is one row per paragraph
        if not xs or not ys:
            for i in xs:
                ob = a.blocks[i]
                ml = [dict(start=0, end=len(ob.text), op="-")] if ob.text.strip() else []
                rows.append(dict(op="-", old=ob, new=None, old_marks=ml, new_marks=[]))
            for j in ys:
                nb = b.blocks[j]
                mr = [dict(start=0, end=len(nb.text), op="+")] if nb.text.strip() else []
                rows.append(dict(op="+", old=None, new=nb, old_marks=[], new_marks=mr))
            continue
        ob, nb = _joined(a.blocks, xs), _joined(b.blocks, ys)
        ml, mr = ([], []) if ob.text == nb.text else _pair_marks(ob.text, nb.text)
        op = "=" if not ml and not mr else "~"
        rows.append(dict(op=op, old=ob, new=nb, old_marks=ml, new_marks=mr))
    return dict(rows=rows, a=a.doc_id, b=b.doc_id)


def side_documents(s: dict, title: str, hit: Hit | None) -> tuple[Document, Document, list[dict]]:
    """The side-by-side rows as two documents of equal length (right = new, left = old; an
    empty 'gap' block where the other side has a paragraph the own side lacks) plus the marks
    [{block, start, end, op, side}] – side 'old' (left, '-') or 'new' (right, '+')."""
    from .models import Block
    left, right, marks = [], [], []
    for bi, r in enumerate(s["rows"]):
        ob, nb = r["old"], r["new"]
        left.append(Block(ob.style, ob.text, ob.indent) if ob is not None else Block("gap", ""))
        right.append(Block(nb.style, nb.text, nb.indent) if nb is not None else Block("gap", ""))
        marks += [dict(m, block=bi, side="old") for m in r["old_marks"]]
        marks += [dict(m, block=bi, side="new") for m in r["new_marks"]]
    rdoc = Document(f"cmp:{s['a']}:{s['b']}", Kind.NORM, title, right, hit)
    ldoc = Document(f"cmp-old:{s['a']}:{s['b']}", Kind.NORM, title, left, hit)
    return rdoc, ldoc, marks


def diff_document(d: dict, title: str, hit: Hit | None) -> tuple[Document, list[dict]]:
    """Diff as a readable Document plus marks [{block, start, end, op}] (code points)."""
    blocks = []
    marks = []
    from .models import Block
    for bi, blk in enumerate(d["blocks"]):
        text = ""
        for s in blk["segs"]:
            if s["op"] != "=":
                marks.append(dict(block=bi, start=len(text), end=len(text) + len(s["text"]), op=s["op"]))
            text += s["text"]
        blocks.append(Block(blk["style"], text))
    return Document(f"diff:{d['a']}:{d['b']}", Kind.NORM, title, blocks, hit), marks


# ---------------------------------------------------------------------- Fassung zum Stichtag
async def law_at(nav, law, date: str):
    """The whole law as in force on `date` (not cached as the law's TOC)."""
    from .service import LawSession, TocEntry
    hits = await nav.ris.law_toc(law.gesetzesnummer, fassung=date)
    if hits and not law.abbr:
        law.abbr = hits[0].abbr
    if hits and not law.title:
        law.title = hits[0].title
    entries = [TocEntry(h.doc_id, h.section or "", h.section_num, None, h.xml_url) for h in hits]
    return LawSession(law, entries, complete=True, info={"fassung": date})


# ---------------------------------------------------------------------- Judikatur zum §
JUD_APPS = ("Justiz", "Vwgh", "Vfgh", "Bvwg")


def norm_query(doc: Document) -> str | None:
    """'ABGB §879', 'B-VG Art7' – the RIS Judikatur 'Norm' field."""
    h = doc.hit
    if not h or not h.section or not h.abbr:
        return None
    m = re.match(r"(§|Art\.?|Artikel)\s*(\S+)", h.section)
    if not m:
        return None
    sym = "§" if m.group(1) == "§" else "Art"
    return f"{h.abbr} {sym}{m.group(2)}"


async def judikatur(nav, doc: Document, refresh: bool = False, emit=None) -> list[Hit]:
    """Decisions/Rechtssätze of OGH, VwGH, VfGH, BVwG citing the §, newest first (cached)."""
    norm = norm_query(doc)
    if not norm:
        return []
    key = f"jud2:{norm}"          # v2: Rechtssatz dates fixed (old entries ignored)
    cached = None if refresh else nav.store.cache_get_json(key, max_age=JUD_MAX_AGE)
    if cached is not None:
        return [_hit_from_cache(d) for d in cached]
    out: list[Hit] = []

    async def one(app: str) -> None:
        try:
            hits = await nav.ris.judikatur(app, norm=norm, rechtssaetze=True, size=100)
        except RisError:
            return
        out.extend(hits)
        if emit:
            hits.sort(key=lambda h: h.date or "", reverse=True)
            emit({"app": app, "hits": [_hit_to_cache(h) | {"badge_label": "RS" if h.doc_type == "Rechtssatz" else "Entsch."}
                                       for h in hits]})

    await asyncio.gather(*(one(a) for a in JUD_APPS))
    out.sort(key=lambda h: h.date or "", reverse=True)
    nav.store.cache_put_json(key, [_hit_to_cache(h) for h in out])
    return out


def _hit_to_cache(h: Hit) -> dict:
    return dict(doc_id=h.doc_id, kind=h.kind.value, title=h.title, subtitle=h.subtitle, xml_url=h.xml_url,
                html_url=h.html_url, web_url=h.web_url, court_app=h.court_app, gz=h.gz, date=h.date,
                doc_type=h.doc_type, meta={k: v for k, v in h.meta.items() if isinstance(v, (str, list))})


def _hit_from_cache(d: dict) -> Hit:
    return Hit(d["doc_id"], Kind(d.get("kind", "decision")), d.get("title", ""), d.get("subtitle", ""),
               xml_url=d.get("xml_url"), html_url=d.get("html_url"), web_url=d.get("web_url"),
               court_app=d.get("court_app"), gz=d.get("gz"), date=d.get("date"), doc_type=d.get("doc_type"),
               meta=d.get("meta") or {})


# ---------------------------------------------------------------------- watchlist
WATCH_SCHEMA = """
CREATE TABLE IF NOT EXISTS watch (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, gesetzesnummer TEXT NOT NULL,
    section TEXT, doc_id TEXT, label TEXT NOT NULL, typ TEXT,
    seen TEXT NOT NULL, seen_doc TEXT, current TEXT, current_doc TEXT, detail TEXT,
    changed INTEGER NOT NULL DEFAULT 0, checked REAL, created REAL NOT NULL,
    UNIQUE(kind, gesetzesnummer, section)
);
"""


def _watch_db(store):
    store.db.executescript(WATCH_SCHEMA)
    return store.db


def watch_add_norm(store, doc: Document) -> dict:
    h = doc.hit
    if not h or not h.gesetzesnummer or not h.section:
        raise ValueError("Nur Bestimmungen eines Gesetzes lassen sich beobachten")
    kund, _ = _norm_meta(doc)
    db = _watch_db(store)
    label = f"{h.section} {h.abbr or ''}".strip()
    typ = "Artikel" if h.section.startswith("Art") else "Paragraph"
    with db:
        db.execute("INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, typ, seen, seen_doc,"
                   " current, current_doc, created) VALUES ('norm',?,?,?,?,?,?,?,?,?,?)",
                   (h.gesetzesnummer, h.section, doc.doc_id, label, typ, kund, doc.doc_id, kund, doc.doc_id,
                    time.time()))
    return dict(watching=True, label=label, list=watch_list(store))


def watch_add_law(store, law, session) -> dict:
    db = _watch_db(store)
    ids = sorted(e.doc_id for e in session.entries) if session.complete else []
    with db:
        db.execute("INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, seen, seen_doc,"
                   " current, current_doc, created) VALUES ('law',?,'',NULL,?,?,NULL,?,NULL,?)",
                   (law.gesetzesnummer, law.label, json.dumps(ids), json.dumps(ids), time.time()))
    return dict(watching=True, label=law.label, list=watch_list(store))


def watch_find(store, kind: str, gnr: str, section: str | None) -> int | None:
    r = _watch_db(store).execute("SELECT id FROM watch WHERE kind=? AND gesetzesnummer=? AND section=?",
                                 (kind, gnr, section or "")).fetchone()
    return r["id"] if r else None


def watch_remove(store, wid: int) -> None:
    with _watch_db(store) as db:
        db.execute("DELETE FROM watch WHERE id=?", (wid,))


def watch_seen(store, wid: int) -> None:
    with _watch_db(store) as db:
        db.execute("UPDATE watch SET seen=COALESCE(current, seen), seen_doc=COALESCE(current_doc, seen_doc),"
                   " changed=0, detail=NULL WHERE id=?", (wid,))


def watch_list(store) -> list[dict]:
    rows = _watch_db(store).execute("SELECT * FROM watch ORDER BY changed DESC, label").fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["old_doc_id"] = r["seen_doc"]
        d["new_doc_id"] = r["current_doc"]
        d["changed"] = bool(r["changed"])
        if r["kind"] == "law":
            d["seen"] = f"{len(json.loads(r['seen'] or '[]'))} Bestimmungen"
            d["current"] = f"{len(json.loads(r['current'] or '[]'))} Bestimmungen"
        out.append(d)
    return out


async def watch_check(nav, emit=None, force: bool = False) -> dict:
    """Has a new BGBl changed a watched § / law since it was last seen? (async, at start)"""
    store = nav.store
    db = _watch_db(store)
    rows = db.execute("SELECT * FROM watch").fetchall()
    now = time.time()
    checked = 0

    async def check(r) -> None:
        nonlocal checked
        if not force and r["checked"] and now - r["checked"] < WATCH_INTERVAL:
            return
        try:
            if r["kind"] == "norm":
                num = re.sub(r"^\D*", "", r["section"] or "")
                num = re.match(r"\d*", num).group() or num
                _, hits = await nav.ris.norms(r["gesetzesnummer"], num, num, r["typ"] or "Paragraph")
                hit = next((h for h in hits if (h.section or "") == r["section"]), None)
                if hit is None:
                    cur, cur_doc, detail = "aufgehoben/nicht mehr geltend", None, "nicht mehr in der geltenden Fassung"
                else:
                    cur, cur_doc = hit.meta.get("kundmachung", ""), hit.doc_id
                    k = parse_kundmachung(cur)
                    detail = change_line(k, hit.date) if k else cur
                changed = cur_doc != r["seen_doc"]
            else:
                hits = await nav.ris.law_toc(r["gesetzesnummer"])
                ids = sorted(h.doc_id for h in hits)
                seen = set(json.loads(r["seen"] or "[]"))
                if not seen:        # first check after adding from an incomplete TOC
                    seen = set(ids)
                    db.execute("UPDATE watch SET seen=? WHERE id=?", (json.dumps(ids), r["id"]))
                new = [h for h in hits if h.doc_id not in seen]
                changed = bool(new) or len(seen - set(ids)) > 0
                names = ", ".join(h.section or h.doc_id for h in new[:6]) + (" …" if len(new) > 6 else "")
                detail = f"{len(new)} Bestimmung(en) neu gefasst: {names}" if new else (
                    "Bestimmungen weggefallen" if changed else "")
                cur, cur_doc = json.dumps(ids), None
            with db:
                db.execute("UPDATE watch SET current=?, current_doc=?, detail=?, changed=?, checked=? WHERE id=?",
                           (cur, cur_doc, detail, int(changed), time.time(), r["id"]))
            checked += 1
            if emit:
                emit({"id": r["id"], "changed": changed})
        except (RisError, Exception) as e:  # noqa: BLE001 – never break the start
            if emit:
                emit({"id": r["id"], "error": str(e)})

    await asyncio.gather(*(check(r) for r in rows))
    lst = watch_list(store)
    return dict(list=lst, changed=sum(1 for w in lst if w["changed"]), checked=checked)


def versions_json(versions: list[NormVersion]) -> list[dict]:
    return [dict(doc_id=v.doc_id, section=v.section, valid_from=v.valid_from, valid_to=v.valid_to,
                 kundmachung=v.kundmachung, change=v.change, xml_url=v.xml_url, web_url=v.web_url,
                 current=v.current, never=v.never, future=v.future, label=v.label(), span=v.span(), hit=v.hit)
            for v in versions]


def parse_versions_fixture(data: dict) -> list[Hit]:
    """Helper for tests: OGD search JSON → Hits."""
    res = data["OgdSearchResult"]["OgdDocumentResults"]
    refs = res.get("OgdDocumentReference") or []
    refs = refs if isinstance(refs, list) else [refs]
    return [parse_brkons(r["Data"]) for r in refs]
