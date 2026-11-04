from ris_core.xmlparse import law_blocks

XML = """<?xml version="1.0" encoding="utf-8"?><risdok xmlns="http://www.bka.gv.at"><nutzdaten>
<abschnitt><kzinhalt><absatz>Bundesrecht konsolidiert</absatz></kzinhalt>
<ueberschrift typ="titel">Inkrafttretensdatum</ueberschrift><absatz typ="erltext">01.01.2017</absatz>
<ueberschrift typ="titel">Text</ueberschrift><ueberschrift typ="para">Erbrechtstitel</ueberschrift>
<absatz typ="abs"><gldsym>§ 533.</gldsym> Das Erbrecht<gdash/>gründet sich.</absatz>
<liste><aufzaehlung ebene="2"><listelem><symbol>1.</symbol>eins;</listelem></aufzaehlung></liste>
<ueberschrift typ="titel">Schlagworte</ueberschrift><absatz typ="erltext">Erbe</absatz>
</abschnitt></nutzdaten></risdok>"""


def test_law_blocks():
    blocks, meta, heading = law_blocks(XML)
    assert heading == "Erbrechtstitel"
    assert [b.style for b in blocks] == ["ptitle", "abs", "li"]
    assert blocks[1].text == "§ 533. Das Erbrecht–gründet sich."
    assert blocks[2].text == "1. eins;" and blocks[2].indent == 2
    assert meta["In Kraft seit"] == "01.01.2017" and meta["Schlagworte"] == "Erbe"


import re
from pathlib import Path

import pytest

from ris_core.xmlparse import _ebene

RIS = Path(__file__).parent / "fixtures" / "ris"


@pytest.mark.parametrize("name", ["estg_24", "kstg_11", "kstg_12"])
def test_real_paragraphs_with_fractional_ebene(name):
    """Regression: RIS sends ebene="0.5" (KStG §§ 11/12) – used to raise int('0.5')."""
    xml = (RIS / f"{name}.xml").read_text(encoding="utf-8")
    blocks, meta, heading = law_blocks(xml)
    assert blocks and all(b.indent >= 0 for b in blocks)
    num = name.split("_")[1]
    assert any(re.match(rf"§ {num}\.", b.text) for b in blocks)


def test_ebene_values():
    assert [_ebene(v, 1) for v in ("1", "0.5", "2.0", "1,5", "", None, "x")] == [1, 0, 2, 2, 1, 1, 1]
