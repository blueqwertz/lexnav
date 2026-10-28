from ris_core.parlament import affected_laws, bgbl_refs, overview_blocks

D_EAG = ("Bundesgesetz, mit dem ein Bundesgesetz über den Ausbau von Energie aus erneuerbaren Quellen "
         "(Erneuerbaren-Ausbau-Gesetz – EAG) erlassen wird sowie das Ökostromgesetz 2012, das "
         "Elektrizitätswirtschafts- und -organisationsgesetz 2010, das Gaswirtschaftsgesetz 2011 und "
         "das Energie-Control-Gesetz geändert werden (Erneuerbaren-Ausbau-Gesetzespaket – EAG-Paket)")
D_BRAEG = ("Bundesgesetz, mit dem die Rechtsanwaltsordnung, die Notariatsordnung, das Disziplinarstatut "
           "für Rechtsanwälte und Rechtsanwaltsanwärter, das EIRAG, das Notariatsprüfungsgesetz, das "
           "Rechtsanwaltsprüfungsgesetz und das Rechtsanwaltstarifgesetz geändert werden "
           "(Berufsrechts-Änderungsgesetz 2020 – BRÄG 2020)")


def test_affected_single():
    assert affected_laws("Bundesgesetz, mit dem das Handelsstatistische Gesetz 1995 geändert wird") == \
        [("Handelsstatistische Gesetz 1995", "geändert")]


def test_affected_two_with_title():
    assert affected_laws("Bundesgesetz, mit dem das Kartellgesetz 2005 und das Wettbewerbsgesetz geändert "
                         "werden (Kartell- und Wettbewerbsrechts-Änderungsgesetz 2021 – KaWeRÄG 2021)") == \
        [("Kartellgesetz 2005", "geändert"), ("Wettbewerbsgesetz", "geändert")]


def test_affected_new_and_changed():
    got = affected_laws(D_EAG)
    assert got[0] == ("EAG", "erlassen")
    assert ("Ökostromgesetz 2012", "geändert") in got
    assert ("Elektrizitätswirtschafts- und -organisationsgesetz 2010", "geändert") in got
    assert ("Energie-Control-Gesetz", "geändert") in got
    assert len(got) == 5


def test_affected_names_with_und_inside():
    got = [n for n, _ in affected_laws(D_BRAEG)]
    assert got == ["Rechtsanwaltsordnung", "Notariatsordnung",
                   "Disziplinarstatut für Rechtsanwälte und Rechtsanwaltsanwärter", "EIRAG",
                   "Notariatsprüfungsgesetz", "Rechtsanwaltsprüfungsgesetz", "Rechtsanwaltstarifgesetz"]


def test_bgbl_refs_and_overview():
    c = {"title": "Kartellgesetz, Änderung", "zitation": "951 d.B.", "gp_code": "XXVII",
         "type": "Regierungsvorlage: Bundes(verfassungs)gesetz", "einlangen": "2021-06-23T00:00:00",
         "description": "Bundesgesetz, mit dem das Kartellgesetz 2005 geändert wird",
         "shortinfo": {"titel": "Schwerpunkte", "teil1": "<ul><li>Punkt eins</li></ul>"},
         "status": {"description": "Beschlossen im Nationalrat<br>Einhellig",
                    "bgbllinks": [{"title": "Bundesgesetzblatt I Nr. 176/2021"}, {"title": "Kunsttext"}]},
         "phase": [{"stages": [{"date": "23.06.2021", "text": "Einlangen im <a href='x'>Nationalrat</a>"}]}],
         "documents": [{"title": "Gesetzestext"}, {"title": "Erläuterungen"}]}
    assert bgbl_refs(c) == ["bgbl i 176/2021"]
    texts = [b.text for b in overview_blocks(c)]
    assert texts[0] == "Kartellgesetz, Änderung"
    assert "951 d.B. XXVII. GP" in texts[1] and "eingelangt 23.06.2021" in texts[1]
    assert "• Kartellgesetz 2005 (geändert)" in texts
    assert "23.06.2021  Einlangen im Nationalrat" in texts
    assert "• BGBl. I Nr. 176/2021" in texts


def test_law_name_variants():
    from ris_core.service import law_name_variants
    v = law_name_variants("Handelsstatistische Gesetz 1995")
    assert v[:2] == ["Handelsstatistische Gesetz 1995", "Handelsstatistisches Gesetz 1995"]
    assert "Handelsstatistisches Gesetz" in v
    assert law_name_variants("Kartellgesetz 2005") == ["Kartellgesetz 2005", "Kartellgesetz"]
