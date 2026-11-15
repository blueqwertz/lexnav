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
