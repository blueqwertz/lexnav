"""EUR-Lex: quick-search rules, CELEX helpers, HTML -> blocks/articles (offline fixtures)."""

from pathlib import Path

import pytest

from ris_core import Kind, parse
from ris_core import eurlex as E

FIX = Path(__file__).parent / "fixtures" / "eu"


@pytest.mark.parametrize("text,celex,section,label,badge", [
    ("vo 2016/679", "32016R0679", None, "DSGVO", "EU-VO"),
    ("Verordnung (EU) 2016/679", "32016R0679", None, "DSGVO", "EU-VO"),
    ("rl 2019/1937", "32019L1937", None, "Whistleblower-RL", "EU-RL"),
    ("Richtlinie 95/46/EG", "31995L0046", None, "RL 1995/46", "EU-RL"),
    ("VO (EG) Nr. 1907/2006", "32006R1907", None, "REACH", "EU-VO"),
    ("vo 1/2003", "32003R0001", None, "Kartell-VO", "EU-VO"),
    ("beschluss 2020/1234", "32020D1234", None, "Beschluss 2020/1234", "Beschl."),
    ("empfehlung 2003/361", "32003H0361", None, "Empfehlung 2003/361", "EU-Empf"),
    ("durchführungsverordnung (eu) 2019/947", "32019R0947", None, "VO 2019/947", "EU-VO"),
    ("delegierte verordnung (eu) 2019/945", "32019R0945", None, "VO 2019/945", "EU-VO"),
    ("dsgvo", "32016R0679", None, "DSGVO", "EU-VO"),
    ("DS-GVO", "32016R0679", None, "DSGVO", "EU-VO"),
    ("art 6 dsgvo", "32016R0679", "6", "Art 6 DSGVO", "EU-VO"),
    ("Art. 6 Abs. 1 lit. f DSGVO", "32016R0679", "6", "Art 6 DSGVO", "EU-VO"),
    ("dsgvo art 17", "32016R0679", "17", "Art 17 DSGVO", "EU-VO"),
    ("art 6 vo 2016/679", "32016R0679", "6", "Art 6 DSGVO", "EU-VO"),
    ("aeuv 267", "12016E", "267", "Art 267 AEUV", "EU-Vtr"),
    ("art 267 aeuv", "12016E", "267", "Art 267 AEUV", "EU-Vtr"),
    ("art 47 grc", "12016P", "47", "Art 47 GRC", "EU-Vtr"),
    ("Art 4 Abs 3 EUV", "12016M", "4", "Art 4 EUV", "EU-Vtr"),
    ("aeuv", "12016E", None, "AEUV", "EU-Vtr"),
    ("dsa", "32022R2065", None, "DSA", "EU-VO"),
    ("dma", "32022R1925", None, "DMA", "EU-VO"),
    ("ai act", "32024R1689", None, "KI-VO", "EU-VO"),
    ("art 5 ki-vo", "32024R1689", "5", "Art 5 KI-VO", "EU-VO"),
    ("nis2", "32022L2555", None, "NIS-2-RL", "EU-RL"),
    ("mica", "32023R1114", None, "MiCAR", "EU-VO"),
    ("art 7 rom i", "32008R0593", "7", "Art 7 Rom I-VO", "EU-VO"),
    ("erwg 26 dsgvo", "32016R0679", "26", "ErwG 26 DSGVO", "EU-VO"),
])
def test_eu_acts(text, celex, section, label, badge):
    q = parse(text)[0]
    assert q.kind is Kind.EU, q
    assert q.celex == celex and q.section == section
    assert q.label() == label and q.badge == badge


@pytest.mark.parametrize("text,case,badge", [
    ("C-311/18", "C-311/18", "EuGH"),
    ("c‑311/18", "C-311/18", "EuGH"),
    ("Rs. C-311/18", "C-311/18", "EuGH"),
    ("T-604/18", "T-604/18", "EuG"),
    ("sa C-311/18", "C-311/18", "GA"),
    ("Schlussanträge C-311/18", "C-311/18", "GA"),
    ("rs 26/62", "26/62", "EuGH"),
])
def test_cases(text, case, badge):
    q = parse(text)[0]
    assert q.kind is Kind.EU and q.case == case and q.badge == badge


def test_case_celex():
    assert E.case_celex("C", 311, "18") == "62018CJ0311"
    assert E.case_celex("C", 26, "62") == "61962CJ0026"
    assert E.case_candidates("C", 311, "18")[:3] == ["62018CJ0311", "62018CC0311", "62018CO0311"]
    assert E.case_label("62018CJ0311") == "C-311/18"
    assert E.case_label("61962CJ0026") == "26/62"
    assert E.case_label("62018TJ0604") == "T-604/18"


@pytest.mark.parametrize("text,celex,badge", [
    ("32016R0679", "32016R0679", "EU-VO"),
    ("celex 32016R0679", "32016R0679", "EU-VO"),
    ("CELEX:62018CJ0311", "62018CJ0311", "EuGH"),
    ("62018CC0311", "62018CC0311", "GA"),
    ("02016R0679-20160504", "02016R0679-20160504", "EU-kons"),
    ("12016E267", "12016E267", "EU-Vtr"),
    ("52020PC0825", "52020PC0825", "COM"),
    ("COM(2020) 825", "52020PC0825", "COM"),
    ("com 2020 825 final", "52020PC0825", "COM"),
])
def test_celex_and_com(text, celex, badge):
    q = parse(text)[0]
    assert q.kind is Kind.EU and q.celex == celex and q.badge == badge


def test_ecli_eu_and_search():
    q = parse("ECLI:EU:C:2020:559")[0]
    assert q.kind is Kind.EU and q.ecli == "ECLI:EU:C:2020:559" and q.badge == "EuGH"
    q = parse("eu datenschutz künstliche intelligenz")[0]
    assert q.kind is Kind.EU and q.text == "datenschutz künstliche intelligenz" and q.court is None
    q = parse("eugh vorratsdatenspeicherung")[0]
    assert q.kind is Kind.EU and q.court == "C" and q.badge == "EuGH"


@pytest.mark.parametrize("text,kind", [
    ("533 abgb", Kind.NORM), ("dsg", Kind.LAW), ("§ 1 dsg", Kind.NORM), ("art 7 b-vg", Kind.NORM),
    ("4 Ob 8/25t", Kind.DECISION), ("G 123/2020", Kind.DECISION), ("RS0014510", Kind.DECISION),
    ("bgbl i 87/2015", Kind.BGBL), ("RV/3100783/2020", Kind.FINDOK), ("estr rz 102", Kind.FINDOK),
    ("ECLI:AT:OGH0002:2025:0040OB00008.25T.0522.000", Kind.DECISION), ("20001898", Kind.SEARCH),
])
def test_austrian_inputs_not_taken_by_eu(text, kind):
    assert parse(text)[0].kind is kind


def test_kind_and_labels():
    assert E.kind_of("32016R0679") == "EU-VO" and E.kind_of("32019L1937") == "EU-RL"
    assert E.kind_of("32020D1234") == "Beschl." and E.kind_of("62018TJ0604") == "EuG"
    assert E.label_for("02016R0679-20160504") == "DSGVO"
    assert E.label_for("32019R0947") == "VO 2019/947"
    assert E.label_for("52020PC0825") == "COM(2020) 825"
    assert E.base_of_consolidated("02016R0679-20160504") == "32016R0679"
    assert E.act_number("2019", "1937") == (2019, 1937)
    assert E.act_number("1049", "2001") == (2001, 1049)
    assert E.act_number("95", "46", "eg") == (1995, 46)


# ---------------------------------------------------------------- HTML
def secs(name):
    return E.sections(E.eu_blocks((FIX / f"{name}.html").read_text(encoding="utf-8")))


def test_oj_regulation_articles():
    s = secs("32016R0679")
    assert [x.label for x in s] == ["Titel", "Art 5", "Art 6", "Art 7"]
    a6 = s[2]
    assert a6.key == "art6" and a6.num == "6" and a6.heading == "Rechtmäßigkeit der Verarbeitung"
    texts = [b.text for b in a6.blocks]
    assert texts[0] == "Artikel 6" and texts[1] == "Rechtmäßigkeit der Verarbeitung"
    assert texts[2].startswith("(1) Die Verarbeitung ist nur rechtmäßig")
    lis = [b for b in a6.blocks if b.style == "li"]
    assert lis[0].text.startswith("a) Die betroffene Person hat ihre Einwilligung") and lis[0].indent == 1
    assert any(b.text.startswith("f) die Verarbeitung ist zur Wahrung") for b in lis)
    assert s[0].blocks[0].style == "h1"


def test_consolidated_same_structure():
    s = secs("02016R0679-20160504")
    a6 = next(x for x in s if x.num == "6")
    assert a6.heading == "Rechtmäßigkeit der Verarbeitung"
    assert any(b.text.startswith("(1) Die Verarbeitung ist nur rechtmäßig") for b in a6.blocks)
    assert any(b.style == "li" and b.text.startswith("a) Die betroffene Person") for b in a6.blocks)


def test_treaty_article():
    s = secs("12016E267")
    art = next(x for x in s if x.num == "267")
    assert art.heading == "(ex-Artikel 234 EGV)"
    assert any(b.text.startswith("a) über die Auslegung der Verträge") for b in art.blocks)


def test_judgment_paragraph_numbers():
    bl = E.eu_blocks((FIX / "62018CJ0311.html").read_text(encoding="utf-8"))
    assert any(b.style == "h2" and b.text.startswith("URTEIL DES GERICHTSHOFS") for b in bl)
    assert any(b.text.startswith("1  Das Vorabentscheidungsersuchen") for b in bl)
    assert any(b.style == "li" and b.text.startswith("– die Auslegung") for b in bl)


def test_com_proposal_titrearticle():
    html = ('<html><body><p class="Titrearticle">Artikel 1<br/>Gegenstand und Anwendungsbereich</p>'
            '<p class="li Point0"><span class="num">(1)</span>Diese Verordnung …</p>'
            '<p class="Titrearticle">Artikel 2<br/>Begriffsbestimmungen</p><p class="Normal">Im Sinne</p>'
            '</body></html>')
    s = E.sections(E.eu_blocks(html))
    assert [(x.label, x.heading) for x in s] == [("Art 1", "Gegenstand und Anwendungsbereich"),
                                                 ("Art 2", "Begriffsbestimmungen")]


def test_division_headings_go_to_next_article():
    html = ('<html><body><p class="oj-doc-ti">VERORDNUNG</p><p class="oj-ti-art">Artikel 1</p>'
            '<p class="oj-sti-art">Gegenstand</p><p class="oj-normal">Text eins</p>'
            '<p class="oj-ti-section-1">KAPITEL II</p><p class="oj-ti-section-2">Grundsätze</p>'
            '<p class="oj-ti-art">Artikel 2</p><p class="oj-sti-art">Zwei</p><p class="oj-normal">Text</p>'
            '<p class="oj-doc-ti">ANHANG I</p><p class="oj-normal">Liste</p></body></html>')
    s = E.sections(E.eu_blocks(html))
    assert [x.label for x in s] == ["Titel", "Art 1", "Art 2", "Anhang I"]
    assert [b.text for b in s[1].blocks] == ["Artikel 1", "Gegenstand", "Text eins"]
    assert [b.text for b in s[2].blocks][:3] == ["KAPITEL II", "Grundsätze", "Artikel 2"]
    assert s[2].heading == "Zwei"
