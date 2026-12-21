import pytest

from ris_core import Kind, parse

CASES = [
    ("533 abgb", Kind.NORM, "§ 533 ABGB"),
    ("§ 533 ABGB", Kind.NORM, "§ 533 ABGB"),
    ("abgb 533", Kind.NORM, "§ 533 ABGB"),
    ("§§ 1295 ff abgb", Kind.NORM, "§ 1295 ABGB"),
    ("1295 abs 2 abgb", Kind.NORM, "§ 1295 ABGB"),
    ("17a abgb", Kind.NORM, "§ 17a ABGB"),
    ("7 bvg", Kind.NORM, "Art 7 B-VG"),
    ("abgb", Kind.LAW, "ABGB (Gesetz)"),
    ("bgbl i 87/2015", Kind.BGBL, "BGBl. I Nr. 87/2015"),
    ("BGBl. I Nr. 87/2015", Kind.BGBL, "BGBl. I Nr. 87/2015"),
    ("bgbl ii 2015/87", Kind.BGBL, "BGBl. II Nr. 87/2015"),
    ("4 Ob 8/25t", Kind.DECISION, "4Ob8/25t"),
    ("Ra 2020/01/0001", Kind.DECISION, "Ra 2020/01/0001"),
    ("G 123/2020", Kind.DECISION, "G 123/2020"),
    ("W123 2234567-1", Kind.DECISION, "W123 2234567-1"),
    ("RS0014510", Kind.DECISION, "RS0014510"),
    ("rv erbrechts-änderungsgesetz", Kind.REGV, "RV: erbrechts-änderungsgesetz"),
    ("jud zu 1295 abgb", Kind.DECISION, "Judikatur: 1295 ABGB"),
]


@pytest.mark.parametrize("text,kind,label", CASES)
def test_parse(text, kind, label):
    q = parse(text)[0]
    assert q.kind is kind
    assert q.label() == label


def test_court_detection():
    assert parse("Ra 2020/01/0001")[0].court == "Vwgh"
    assert parse("E 1234/2021")[0].court == "Vfgh"
    assert parse("4Ob8/25t")[0].court == "Justiz"


@pytest.mark.parametrize("text,kind,label", [
    ("rv 958 xxvii", Kind.REGV, "RV 958 d.B. XXVII. GP"),
    ("958 BlgNR 27. GP", Kind.REGV, "RV 958 d.B. XXVII. GP"),
    ("erläut rv 958 blgnr xxvii. gp", Kind.REGV, "RV 958 d.B. XXVII. GP"),
    ("rv erbrechts-änderungsgesetz", Kind.REGV, "RV: erbrechts-änderungsgesetz"),
    ("RV/3100783/2020", Kind.FINDOK, "Findok GZ RV/3100783/2020"),
    ("estr rz 102", Kind.FINDOK, "EStR Rz 102"),
    ("rz 102 estr", Kind.FINDOK, "EStR Rz 102"),
    ("EStR 2000 Rz 102", Kind.FINDOK, "EStR 2000 Rz 102"),
    ("findok liebhaberei", Kind.FINDOK, "Findok: liebhaberei"),
])
def test_rv_findok(text, kind, label):
    q = parse(text)[0]
    assert q.kind is kind
    assert q.label() == label


@pytest.mark.parametrize("text,gz,court", [
    ("RV/0123-W/09", "RV/0123-W/09", "BFG"),
    ("fsrv/0012-l/08", "FSRV/0012-L/08", "BFG"),
    ("BMF-010203/0252-VI/6/2013", "BMF-010203/0252-VI/6/2013", "BMF"),
    ("2025-0.445.567", "2025-0.445.567", "BMF"),
    ("RV/7100123/2019", "RV/7100123/2019", "BFG"),
])
def test_findok_gz(text, gz, court):
    q = parse(text)[0]
    assert q.kind is Kind.FINDOK and q.gz == gz and q.court == court


def test_findok_clean_title():
    from ris_core.findok import clean_title
    assert clean_title("EStR 2000, Einkommensteuerrichtlinien\xa02000 - Inhaltsverzeichnis") == \
        "EStR 2000, Einkommensteuerrichtlinien 2000"
    assert clean_title("LRL 2012, Liebhabereirichtlinien 2012, Inhaltsverzeichnis") == \
        "LRL 2012, Liebhabereirichtlinien 2012"


def test_rank_laws_prefers_current_federal_law():
    """'27 estg': EStG 1972 (repealed) / EStG 1988 / VO 'Bausparen gemäß § 108 EStG 1988'."""
    from ris_core import Navigator, Store
    from ris_core.service import LawRef
    nav = Navigator(Store(":memory:"))
    e72 = LawRef("10004110", "EStG 1972", "Einkommensteuergesetz 1972", "BG")
    e88 = LawRef("10004570", "EStG 1988", "Einkommensteuergesetz 1988", "BG")
    vo = LawRef("20004310", None, "Bausparen gemäß § 108 EStG 1988", "V")
    got = nav._rank_laws("estg", [(e72, True, ["EStG 1972"]), (e88, False, ["EStG 1988"]),
                                   (vo, False, ["", "Bausparen gemäß § 108 EStG 1988"])])
    assert got == [e88] and nav.store.law_get("estg")["gesetzesnummer"] == "10004570"
    # two current laws with the same base name: list, repealed + VO at the end and marked
    a = LawRef("1", "XG 2001", "X-Gesetz 2001", "BG")
    b = LawRef("2", "XG 2010", "X-Gesetz 2010", "BG")
    old = LawRef("3", "XG 1990", "X-Gesetz 1990", "BG")
    v = LawRef("4", None, "Verordnung zum XG", "V")
    got = nav._rank_laws("xg", [(old, True, ["XG 1990"]), (v, False, ["", "Verordnung zum XG"]),
                                 (a, False, ["XG 2001"]), (b, False, ["XG 2010"])])
    assert [x.gesetzesnummer for x in got] == ["1", "2", "4", "3"]
    assert got[2].typ == "Verordnung" and got[3].typ == "BG · aufgehoben"


@pytest.mark.parametrize("text,label", [
    ("kstg 1988", "KStG 1988 (Gesetz)"), ("11 kstg 1988", "§ 11 KStG 1988"),
    ("§ 11 KStG 1988", "§ 11 KStG 1988"), ("estg 1988 § 24", "§ 24 EStG 1988"),
    ("1295 abgb", "§ 1295 ABGB"), ("§ 2000 abgb", "§ 2000 ABGB"),
])
def test_year_belongs_to_law_name(text, label):
    assert parse(text)[0].label().lower() == label.lower()


def test_rank_laws_drops_appendix_twin():
    from ris_core import Navigator, Store
    from ris_core.service import LawRef
    nav = Navigator(Store(":memory:"))
    main = LawRef("10004873", "UStG 1994", "Umsatzsteuergesetz 1994", "BG")
    anh = LawRef("10004929", "UStG 1994", "Umsatzsteuergesetz 1994 – Anhang (Binnenmarkt)", "BG")
    assert nav._rank_laws("ustg", [(main, False, ["UStG 1994"]), (anh, False, ["UStG 1994"])]) == [main]


@pytest.mark.parametrize("text,kind,law,section", [
    ("§ 1325 und 1326 ABGB", Kind.NORM, "ABGB", "1325"),
    ("1325 und 1326 abgb", Kind.NORM, "ABGB", "1325"),
    ("ABGB 1325 bis 1328", Kind.NORM, "ABGB", "1325"),
    ("§§ 1325, 1326 ABGB", Kind.NORM, "ABGB", "1325"),
    ("§§ 1325-1328 ABGB", Kind.NORM, "ABGB", "1325"),
    ("§ 1325–1328 ABGB", Kind.NORM, "ABGB", "1325"),
    ("§ 1295ff ABGB", Kind.NORM, "ABGB", "1295"),
    ("§ 12f ABGB", Kind.NORM, "ABGB", "12f"),
    ("§ 3 Jahre", Kind.NORM, "Jahre", "3"),
    ("ABGB 200 Jahre", Kind.LAW, "ABGB 200 Jahre", None),
    ("EStG 10000 Euro", Kind.LAW, "EStG 10000 Euro", None),
    ("ABGB 5 %", Kind.LAW, "ABGB 5 %", None),
    ("StGB 3 Jahre Haft", Kind.SEARCH, None, None),
])
def test_further_provisions_and_quantities(text, kind, law, section):
    q = parse(text)[0]
    assert (q.kind, q.law, q.section) == (kind, law, section)
    if kind is Kind.LAW:
        assert parse(text)[1].kind is Kind.SEARCH


@pytest.mark.parametrize("text,first", [
    ("Badegewässer-RL", Kind.EU), ("Kommunalabwasser-Richtlinie", Kind.EU), ("Nitrat-RL", Kind.EU),
    ("Quirl", Kind.LAW), ("Lohnsteuerrichtlinie", Kind.LAW), ("Klausel-RL", Kind.EU),
])
def test_eu_directive_by_subject(text, first):
    qs = parse(text)
    assert qs[0].kind is first
    if first is Kind.EU and not qs[0].celex:
        assert qs[0].badge == "EU-RL" and qs[0].text.endswith(" Richtlinie")
        assert [q.kind for q in qs[1:]] == [Kind.LAW, Kind.SEARCH]


@pytest.mark.parametrize("text,celex,section", [
    ("Nitrat-RL", "31991L0676", None), ("UVP-RL", "32011L0092", None), ("uvp-rl art 4", "32011L0092", "4"),
    ("FFH-RL Art 6 Abs 3", "31992L0043", "6"), ("Wasserrahmenrichtlinie", "32000L0060", None),
])
def test_eu_environmental_directives(text, celex, section):
    q = parse(text)[0]
    assert (q.kind, q.celex, q.section) == (Kind.EU, celex, section)
