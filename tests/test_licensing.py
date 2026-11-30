"""Free/Pro status per account, driven by a fake payment server that signs webhooks (LEX-58)."""

import json
import re
from pathlib import Path

import httpx
import pytest
from starlette.testclient import TestClient

from ris_core import licensing
from ris_core.licensing import PRO_KINDS, PRO_OPS, sign
from ris_core.web import WEB_OPS, Config, create_app
from test_web import Rpc, connect

SECRET = "test-secret-not-real"
ACCOUNT = "acc-00000001"
DAY = 86400


class FakePayments:
    """Stands in for the payment provider: signs events like the real one would, no network."""

    def __init__(self, client, clock):
        self.client, self.clock, self.n = client, clock, 0

    def send(self, type, *, period_end, account=ACCOUNT, event_id=None, occurred_at=None,
             secret=SECRET, signed_at=None):
        self.n += 1
        body = json.dumps(dict(event_id=event_id or f"evt_{self.n}", type=type, account=account,
                               occurred_at=occurred_at if occurred_at is not None else int(self.clock[0]),
                               period_end=period_end)).encode()
        header = sign(secret, body, int(self.clock[0]) if signed_at is None else signed_at)
        return self.client.post("/billing/webhook", content=body,
                                headers={"LexNav-Signature": header, "content-type": "application/json"})


@pytest.fixture
def env(tmp_path):
    clock = [1_800_000_000]
    cfg = Config(data_dir=tmp_path, billing_secret=SECRET, pro_enforce=True, pro_grace_days=3)
    app = create_app(cfg, resolve_account=lambda c: ACCOUNT if c.cookies.get("acc") == "x" else None,
                     inner_transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})))
    app.state.licenses.clock = lambda: clock[0]
    with TestClient(app) as client:
        yield client, FakePayments(client, clock), clock


def plan(client, cookie="x"):
    with connect(client, cookie) as ws:
        return Rpc(ws).call("plan")["result"]


def test_purchase_makes_pro_and_cancellation_ends_after_period_plus_grace(env):
    client, pay, clock = env
    assert plan(client)["tier"] == "free"
    end = clock[0] + 30 * DAY
    assert pay.send("purchase", period_end=end).json() == {"status": "applied"}
    assert plan(client) == dict(tier="pro", beta=False, pro_until=end, canceled=False, trial=False)

    clock[0] += 10 * DAY
    assert pay.send("cancellation", period_end=end).status_code == 200
    assert plan(client) == dict(tier="pro", beta=False, pro_until=end, canceled=True, trial=False)

    clock[0] = end + 3 * DAY - 1            # period over, still in grace
    assert plan(client)["tier"] == "pro"
    clock[0] = end + 3 * DAY                # grace over
    assert plan(client)["tier"] == "free"


def test_renewal_extends_and_resubscribe_clears_cancellation(env):
    client, pay, clock = env
    end = clock[0] + 30 * DAY
    pay.send("purchase", period_end=end)
    pay.send("cancellation", period_end=end)
    clock[0] += DAY
    pay.send("renewal", period_end=end + 30 * DAY)
    assert plan(client) == dict(tier="pro", beta=False, pro_until=end + 30 * DAY, canceled=False, trial=False)


def test_cancellation_never_shortens_the_paid_period(env):
    client, pay, clock = env
    end = clock[0] + 30 * DAY
    pay.send("purchase", period_end=end)
    clock[0] += 1
    pay.send("cancellation", period_end=clock[0])      # bogus early end
    assert plan(client)["pro_until"] == end


def test_duplicate_and_stale_events_are_ignored(env):
    client, pay, clock = env
    end = clock[0] + 30 * DAY
    assert pay.send("purchase", period_end=end, event_id="evt_a").json() == {"status": "applied"}
    assert pay.send("purchase", period_end=end + 99 * DAY, event_id="evt_a").json() == {"status": "duplicate"}
    assert plan(client)["pro_until"] == end
    stale = pay.send("cancellation", period_end=end, occurred_at=clock[0] - 100)
    assert stale.status_code == 200
    assert plan(client)["canceled"] is False


@pytest.mark.parametrize("tamper", ["secret", "stale", "garbage"])
def test_webhook_rejects_bad_signature_replay_and_garbage(env, tamper):
    client, pay, clock = env
    end = clock[0] + 30 * DAY
    if tamper == "secret":
        r = pay.send("purchase", period_end=end, secret="wrong")
    elif tamper == "stale":
        r = pay.send("purchase", period_end=end, signed_at=clock[0] - 301)
    else:
        r = client.post("/billing/webhook", content=b"{}", headers={"LexNav-Signature": "nonsense"})
    assert r.status_code == 401
    assert plan(client)["tier"] == "free"


def test_webhook_validates_payload_after_signature(env):
    client, pay, clock = env
    r = pay.send("refund", period_end=1)
    assert r.status_code == 400
    r = pay.send("purchase", period_end=1, account="../etc")
    assert r.status_code == 400
    body = b"x" * 5000
    big = client.post("/billing/webhook", content=body,
                      headers={"LexNav-Signature": sign(SECRET, body, int(clock[0]))})
    assert big.status_code == 413


def test_without_secret_there_is_no_webhook(tmp_path):
    app = create_app(Config(data_dir=tmp_path, pro_enforce=True),
                     inner_transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})))
    with TestClient(app) as client:
        assert client.post("/billing/webhook", content=b"{}").status_code in (404, 405)


def test_pro_status_belongs_to_the_account(env):
    client, pay, clock = env
    pay.send("purchase", period_end=clock[0] + 30 * DAY, account="acc-other-01")
    assert plan(client)["tier"] == "free"
    assert plan(client, cookie=None)["tier"] == "free"


def test_free_account_gets_friendly_refusal_on_server_but_can_read(env):
    client, pay, clock = env
    with connect(client, "x") as ws:
        rpc = Rpc(ws)
        for op, data in [("marks_add", {}), ("judikatur", {}), ("norm_diff", {}),
                         ("watch_toggle", {}), ("projects", {"op": "new", "name": "x"}),
                         ("run_query", {"query": {"kind": "eu"}}), ("search", {"text": "eu verordnung 2016/679"}),
                         ("search", {"text": "estr rz 102"})]:
            m = rpc.call(op, **data)
            assert m["error_type"] == "ProRequired", (op, m)
            assert "Pro-Funktion" in m["error"] or "Pro-Funktionen" in m["error"]
        # reading, history, export and deleting stay available
        for op in ("plan", "hello", "highlights_all", "watch_list", "projects", "data_export", "history"):
            assert "result" in rpc.call(op), op
        hello = rpc.call("hello")["result"]
        assert hello["plan"]["tier"] == "free"
        assert "result" in rpc.call("search", text="533 abgb")


def test_purchase_applies_to_a_connection_that_is_already_open(env):
    client, pay, clock = env
    with connect(client, "x") as ws:
        rpc = Rpc(ws)
        assert rpc.call("watch_list")["result"] == []
        assert rpc.call("marks_add")["error_type"] == "ProRequired"
        pay.send("purchase", period_end=clock[0] + 30 * DAY)
        assert rpc.call("marks_add").get("error_type") != "ProRequired"


def test_cut_is_off_without_enforcement(tmp_path):
    app = create_app(Config(data_dir=tmp_path),
                     resolve_account=lambda c: ACCOUNT,
                     inner_transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})))
    with TestClient(app) as client, connect(client, "x") as ws:
        rpc = Rpc(ws)
        assert rpc.call("plan")["result"] == dict(tier="pro", beta=True, pro_until=None, canceled=False, trial=False)
        assert rpc.call("marks_add").get("error_type") != "ProRequired"


def test_server_cut_matches_features_ts():
    """features.ts is the one declaration; the server lists must not drift from it."""
    src = (Path(__file__).parents[1] / "apps/desktop/src/shared/features.ts").read_text()
    block = re.search(r"SERVER_OPS = \[(.*?)\]", src, re.S).group(1)
    assert set(re.findall(r"'([\w:]+)'", block)) == set(PRO_OPS) | {"projects:new"}
    kinds = re.search(r"SERVER_KINDS = \[(.*?)\]", src, re.S).group(1)
    assert set(re.findall(r"'(\w+)'", kinds)) == set(PRO_KINDS)
    assert PRO_OPS <= set(WEB_OPS)


def eu_upstream(request):
    """Canned EU answer so a name lookup like "DSGVO" really resolves to an EU law."""
    return httpx.Response(200, json={"results": {"bindings": [
        {"celex": {"value": "32016R0679"}, "t": {"value": "Datenschutz-Grundverordnung"}}]}})


def test_free_account_cannot_reach_findok_or_eu_by_any_route(tmp_path):
    import sqlite3

    cfg = Config(data_dir=tmp_path, billing_secret=SECRET, pro_enforce=True)
    app = create_app(cfg, resolve_account=lambda c: ACCOUNT if c.cookies.get("acc") == "x" else None,
                     inner_transport=httpx.MockTransport(eu_upstream))
    with TestClient(app) as client, connect(client, "x") as ws:
        rpc = Rpc(ws)
        eu_law = dict(gesetzesnummer="eu:32016R0679", abbr="DSGVO", title="DSGVO")
        fi_law = dict(gesetzesnummer="findok:EStR", abbr="EStR", title="EStR")
        eu_hit = dict(doc_id="eu:32016R0679#art6", kind="eu", title="t")
        fi_hit = dict(doc_id="findok:abc", kind="findok", title="t")
        calls = [
            ("open_doc", dict(hit=eu_hit)), ("open_doc", dict(hit=fi_hit)),
            ("norm_version", dict(hit=eu_hit)),
            ("session_open", dict(law=eu_law, focus=None)), ("session_open", dict(law=fi_law)),
            ("choose_law", dict(law=eu_law, query=dict(kind="norm", law="DSGVO"))),
            ("choose_law", dict(law=fi_law, query=dict(kind="findok"))),
            ("choose_norm", dict(law=eu_law, query=dict(kind="eu"))),
        ]
        for op, data in calls:
            m = rpc.call(op, **data)
            assert m.get("error_type") == "ProRequired", (op, data, m)
        # open_law_name resolves RIS laws only (resolve_law); the answer check is a safety net
        m = rpc.call("open_law_name", name="DSGVO")
        assert m["result"]["law"] is None and m["result"]["laws"] == []
        # stored items and marks that point at Findok/EU stay listed but do not open
        assert "result" in rpc.call("projects")      # creates the default project
        db = sqlite3.connect(tmp_path / "users" / f"{ACCOUNT}.db")
        db.execute("INSERT INTO project_items (project_id, kind, ref, label, title, position) "
                   "SELECT id, 'law', 'eu:32016R0679', 'DSGVO', 'DSGVO', 0 FROM projects LIMIT 1")
        db.commit()
        item = db.execute("SELECT id FROM project_items WHERE ref = 'eu:32016R0679'").fetchone()[0]
        db.close()
        assert rpc.call("item_open", id=item).get("error_type") == "ProRequired"
        assert "result" in rpc.call("projects")      # the list itself stays readable


def test_answer_check_withholds_findok_or_eu_laws_for_free(tmp_path):
    from ris_core.licensing import Licenses
    from ris_core.web import WebBridge

    licenses = Licenses(tmp_path / "b.db", enforce=True)
    licenses.open()
    bridge = WebBridge.__new__(WebBridge)
    bridge.account, bridge.licenses = ACCOUNT, licenses
    eu = dict(gesetzesnummer="eu:32016R0679", source="eu")
    with pytest.raises(licensing.ProRequired):
        bridge.check_pro_result("open_law_name", dict(law=eu, laws=[], open_hit=None))
    with pytest.raises(licensing.ProRequired):
        bridge.check_pro_result("open_law_name", dict(law=None, laws=[eu], open_hit=None))
    bridge.check_pro_result("open_law_name", dict(law=dict(gesetzesnummer="10001622", source="ris"),
                                                  laws=[], open_hit=None))


def test_trial_runs_14_days_without_grace_once_per_account_and_purchase_replaces_it(env):
    client, pay, clock = env
    lic = client.app.state.licenses
    start = clock[0]
    got = lic.grant(ACCOUNT, trial=True)
    assert got == dict(tier="pro", beta=False, pro_until=start + 14 * DAY, canceled=False, trial=True)
    assert plan(client)["trial"] is True
    clock[0] = start + 14 * DAY - 1
    assert plan(client)["tier"] == "pro"
    clock[0] = start + 14 * DAY                      # no grace for a trial
    assert plan(client)["tier"] == "free"
    with pytest.raises(ValueError):                  # only once per account
        lic.grant(ACCOUNT, trial=True)
    pay.send("purchase", period_end=clock[0] + 30 * DAY)
    assert plan(client)["tier"] == "pro" and plan(client)["trial"] is False


def test_grant_and_revoke_are_account_local_and_keep_data(env):
    client, pay, clock = env
    lic = client.app.state.licenses
    lic.grant("acc-other-01", days=30)
    assert plan(client)["tier"] == "free"            # the other account's plan does not leak
    assert lic.plan("acc-other-01")["tier"] == "pro"
    lic.grant(ACCOUNT, days=30)
    assert plan(client)["tier"] == "pro"
    lic.revoke(ACCOUNT)
    assert plan(client)["tier"] == "free"
    assert lic.plan("acc-other-01")["tier"] == "pro"
    with connect(client, "x") as ws:                 # Free again: reading and export still work
        rpc = Rpc(ws)
        for op in ("highlights_all", "data_export"):
            assert "result" in rpc.call(op), op
    with pytest.raises(ValueError):
        lic.grant("x", days=1)                       # invalid account id


def test_old_database_without_trial_column_is_migrated(tmp_path):
    import sqlite3
    db = sqlite3.connect(tmp_path / "billing.db")
    db.executescript("CREATE TABLE entitlements (account TEXT PRIMARY KEY, period_end INTEGER NOT NULL,"
                     " canceled INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL);"
                     "INSERT INTO entitlements VALUES ('acc-old-0001', 2000000000, 0, 1);")
    db.commit(); db.close()
    from ris_core.licensing import Licenses
    lic = Licenses(tmp_path / "billing.db", enforce=True, clock=lambda: 1_900_000_000)
    lic.open()
    assert lic.plan("acc-old-0001")["tier"] == "pro"
    lic.close()


def test_admin_command(tmp_path, capsys):
    from ris_core.licensing import main
    d = ["--data-dir", str(tmp_path)]
    assert main(["grant-trial", "acc-cli-0001", *d]) == 0
    assert '"trial": true' in capsys.readouterr().out
    assert main(["grant-trial", "acc-cli-0001", *d]) == 1
    assert main(["revoke", "acc-cli-0001", *d]) == 0
    assert '"tier": "free"' in capsys.readouterr().out
    assert main(["grant-pro", "acc-cli-0001", "--days", "5", *d]) == 0
    assert '"tier": "pro"' in capsys.readouterr().out


def test_free_account_cannot_open_stored_findok_documents_or_marks(tmp_path):
    """Findok doc ids are raw segment ids: the kind lives in the stored hit_info JSON (QA round 2)."""
    import sqlite3

    cfg = Config(data_dir=tmp_path, billing_secret=SECRET, pro_enforce=True)
    app = create_app(cfg, resolve_account=lambda c: ACCOUNT if c.cookies.get("acc") == "x" else None,
                     inner_transport=httpx.MockTransport(eu_upstream))
    info = json.dumps({"kind": "findok", "title": "t", "meta": {"findok": "SEG1"}})
    with TestClient(app) as client, connect(client, "x") as ws:
        rpc = Rpc(ws)
        assert "result" in rpc.call("projects")
        db = sqlite3.connect(tmp_path / "users" / f"{ACCOUNT}.db")
        db.execute("INSERT INTO project_items (project_id, position, kind, ref, label, title) "
                   "SELECT id, 5, 'doc', 'SEG1', 'BFG', ? FROM projects LIMIT 1", (info,))
        db.execute("INSERT INTO highlights (doc_id, block, start, end, color, text, created) "
                   "VALUES ('SEG1', 0, 0, 3, 1, 'abc', 0)")
        db.execute("INSERT INTO settings (key, value) VALUES ('doc:SEG1', ?)", (info,))
        db.commit()
        item = db.execute("SELECT id FROM project_items WHERE ref = 'SEG1'").fetchone()[0]
        mark = db.execute("SELECT id FROM highlights").fetchone()[0]
        db.close()
        assert rpc.call("item_open", id=item).get("error_type") == "ProRequired"
        assert rpc.call("highlight_open", id=mark).get("error_type") == "ProRequired"
        # a client hit that only claims another kind but carries the Findok/EU routing meta
        sneaky = dict(doc_id="SEG1", kind="decision", title="t", meta={"findok": "SEG1"})
        for op in ("open_doc", "summary", "norm_version"):
            assert rpc.call(op, hit=sneaky).get("error_type") == "ProRequired", op
        assert "result" in rpc.call("highlights_all")        # the marks stay listed
