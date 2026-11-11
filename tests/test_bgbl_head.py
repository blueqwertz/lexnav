from ris_core.models import Hit, Kind
from ris_core.service import bgbl_head, short_title

META = {"Bgblnummer": "BGBl. I Nr. 62/2026", "Ausgabedatum": "2026-07-29", "Typ": "Bundesgesetz",
        "Gesetzgebungsperiode": "XXVIII", "DatumNationalrat": "2026-07-08", "NummerNationalrat": "89",
        "DatumBundesrat": "2026-07-16", "NummerBundesrat": "994", "Regierungsvorlage": "523",
        "AusschussberichtNationalrat": "561", "Aenderung": "11838", "AusschussberichtBundesrat": "11839"}


def test_bgbl_head_like_ris():
    h = Hit("BGBLA_2026_I_62", Kind.BGBL, "BGBl. I Nr. 62/2026", web_url="https://ogd.ris.bka.gv.at/eli/bgbl/I/2026/62/20260729",
            meta=META)
    lines = [b.text for b in bgbl_head(h)]
    assert all(b.style == "meta" for b in bgbl_head(h))
    assert lines == [
        "Bundesgesetz · ausgegeben am 29.07.2026 · Gesetzgebungsperiode XXVIII",
        "Nationalrat: Regierungsvorlage 523 d.B. · Ausschussbericht 561 d.B. · Sitzung 89 · Beschluss 08.07.2026",
        "Bundesrat: Änderung im Plenum des Nationalrates 11838 · Ausschussbericht 11839 · Sitzung 994 · Beschluss 16.07.2026",
        "Dokumentnummer BGBLA_2026_I_62 · ELI https://www.ris.bka.gv.at/eli/bgbl/I/2026/62/20260729",
    ]


def test_bgbl_head_empty_for_pdf_archive():
    assert bgbl_head(Hit("1950_1_0", Kind.BGBL, "BGBl. Nr. 1/1950", meta={"Bgblnummer": "BGBl. Nr. 1/1950"})) == []


def test_short_title():
    assert short_title("Bundesgesetz, mit dem … geändert werden (Budgetbegleitgesetz 2027-2028) ") == "Budgetbegleitgesetz 2027-2028"
    assert short_title("Bundesgesetz über X") == "Bundesgesetz über X"


def test_history_label_uses_resolved_result():
    from ris_core.query import parse
    from ris_core.service import LawRef, Outcome, history_label
    q = parse("35 gmbhg")[0]
    law = LawRef("10001720", "GmbHG", "GmbH-Gesetz")
    hit = Hit("NOR1", Kind.NORM, "GmbH-Gesetz", section="§ 35", abbr="GmbHG")
    assert history_label(Outcome(q, open_hit=hit, law=law)) == "§ 35 GmbHG (GmbH-Gesetz)"
    b = Hit("BGBLA_2026_I_62", Kind.BGBL, "x", meta={"Bgblnummer": "BGBl. I Nr. 62/2026", "titel": "… (Budgetbegleitgesetz 2027-2028)"})
    assert history_label(Outcome(parse("bgbl i 62/2026")[0], open_hit=b)) == "BGBl. I Nr. 62/2026 (Budgetbegleitgesetz 2027-2028)"
