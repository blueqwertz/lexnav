"""Optional AI interpreter for quick-search input the rules don't understand.

The model never returns documents – only structured search parameters, which are then run
against the RIS like any rule-based query. Enabled when the `anthropic` package is installed
and credentials are available (ANTHROPIC_API_KEY or an `ant auth login` profile).
Model: RIS_NAVIGATOR_MODEL (default claude-opus-5-5).
"""

from __future__ import annotations

import json
import os

from .models import Kind, Query

SYSTEM = """Du übersetzt Suchanfragen zum österreichischen Recht in präzise RIS-Suchparameter.
Antworte ausschließlich mit JSON nach Schema. Felder, die nicht passen, auf null setzen.

kind:
- "norm": konkrete Bestimmung (law = Abkürzung wie ABGB, StGB, B-VG, KSchG; section = Nummer
  wie "1295" oder "17a"; section_type "Paragraph" | "Artikel" | "Anlage").
- "law": ganzes Gesetz (nur law).
- "decision": Gerichtsentscheidung. court = "Justiz" (OGH/OLG/LG/BG), "Vfgh", "Vwgh", "Bvwg",
  "Lvwg", "Dsk". gz = Geschäftszahl, falls bekannt; sonst text = Suchworte oder Norm
  (z.B. "1295 ABGB").
- "bgbl": Bundesgesetzblatt (bgbl_teil I|II|III, bgbl_nr, bgbl_jahr).
- "regv": Regierungsvorlage (text = Titel/Stichwort des Gesetzes).
- "search": Volltextsuche im Bundesrecht (text = wenige, präzise Suchworte).

Nutze dein Wissen: "Gewährleistung Verbraucher" -> norm VGG; "Notwehr" -> norm StGB 3;
"Kündigungsschutz Mieter" -> norm MRG 30; "Gleichheitssatz" -> norm B-VG Art 7.
Erfinde keine Geschäftszahlen."""

SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": ["norm", "law", "decision", "bgbl", "regv", "search"]},
        "law": {"type": ["string", "null"]},
        "section": {"type": ["string", "null"]},
        "section_type": {"type": ["string", "null"], "enum": ["Paragraph", "Artikel", "Anlage", None]},
        "court": {"type": ["string", "null"]},
        "gz": {"type": ["string", "null"]},
        "text": {"type": ["string", "null"]},
        "bgbl_teil": {"type": ["string", "null"]},
        "bgbl_nr": {"type": ["string", "null"]},
        "bgbl_jahr": {"type": ["string", "null"]},
        "explanation": {"type": "string"},
    },
    "required": ["kind", "law", "section", "section_type", "court", "gz", "text",
                 "bgbl_teil", "bgbl_nr", "bgbl_jahr", "explanation"],
    "additionalProperties": False,
}


class Interpreter:
    def __init__(self) -> None:
        self.model = os.environ.get("RIS_NAVIGATOR_MODEL", "claude-opus-5-5")
        self._client = None
        self.error: str | None = None
        try:
            import anthropic  # noqa: F401
        except ImportError:
            self.error = "Paket 'anthropic' nicht installiert (uv sync --extra ai)"

    @property
    def available(self) -> bool:
        return self.error is None

    def _get_client(self):
        if self._client is None:
            import anthropic
            self._client = anthropic.AsyncAnthropic()
        return self._client

    async def interpret(self, text: str) -> Query | None:
        if not self.available:
            return None
        import anthropic
        client = self._get_client()
        try:
            resp = await client.beta.messages.create(
                model=self.model,
                max_tokens=1024,
                system=SYSTEM,
                messages=[{"role": "user", "content": text}],
                output_config={"effort": "low",
                               "format": {"type": "json_schema", "schema": SCHEMA}},
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
            )
        except (anthropic.AuthenticationError, TypeError):
            # TypeError: the SDK could not resolve any credentials
            self.error = "Keine Anthropic-Zugangsdaten (ANTHROPIC_API_KEY oder `ant auth login`)"
            return None
        except anthropic.APIConnectionError as e:
            self.error = f"KI nicht erreichbar: {e}"
            return None
        except anthropic.APIStatusError as e:
            self.error = f"KI-Fehler {e.status_code}"
            return None
        if resp.stop_reason == "refusal":
            return None
        txt = next((b.text for b in resp.content if b.type == "text"), None)
        if not txt:
            return None
        d = json.loads(txt)
        try:
            kind = Kind(d["kind"])
        except ValueError:
            return None
        return Query(
            kind=kind, law=d.get("law"), section=d.get("section"),
            section_type=d.get("section_type") or "Paragraph", court=d.get("court"),
            gz=d.get("gz"), text=d.get("text"), bgbl_teil=d.get("bgbl_teil"),
            bgbl_nr=d.get("bgbl_nr"), bgbl_jahr=d.get("bgbl_jahr"),
            note="KI: " + (d.get("explanation") or ""),
        )
