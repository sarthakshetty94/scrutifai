"""The experimental third level of Leads (open edition): under a sub-Lead, up to 3 group Leads (L1·G1..) with up to 3
workers each (L1·G1·W1..). Groups stay at 3, the full tree is 52 computers, and a team is never bigger than the
computers this PC runs at once. A group Lead is to its sub-Lead what a sub-Lead is to the main Lead. With an add-on
loaded the level is refused: that is tested with the add-on."""

import json
import uuid

import pytest
from sqlalchemy import select, update

from api import team_autostart as auto
from api import teams as teams_mod
from api.routes import mcp
from core import apitokens
from core.hostproto import StartRun
from core.settings import settings
from db.models import Host, Run, RunEvent, TeamMessage, TeamPin, TeamProposal, TeamReceipt
from tests.api.test_mcp import FakeHub, _settings, _token, hub, rpc, text_of  # noqa: F401  (fixtures)
from tests.api.test_team_tree import _accept, _labels, _member_head, _pending, _propose_as
from tests.api.test_teams_v2 import H, OPUS, SONNET, _big_host, _feed, _new, _running, _teams_on, mcall  # noqa: F401

M = SONNET["id"]
FULL = {"sub_leads": 3, "workers_each": 3, "lead_workers": 3, "group_leads": 3, "group_workers": 3}
SMALL = {"sub_leads": 1, "workers_each": 1, "lead_workers": 0, "group_leads": 2, "group_workers": 2}  # 1+1+1+2*3 = 9


@pytest.fixture(autouse=True)
def _a_big_pc(monkeypatch):
    """What the open Compose file sets: the team setting is the full experimental tree, and the PC runs 60 at once."""
    monkeypatch.setattr(settings, "team_max_seats", 52)
    monkeypatch.setattr(settings, "max_cpu_runs", 60)
    monkeypatch.setattr(settings, "external_gpu", True)
    monkeypatch.setattr(apitokens, "MAX_LIVE", 500)  # these tests make one token for every member they speak as


async def _roomy_host(db, slots=60):
    await _big_host(db)
    await db.execute(update(Host).values(total_slots=slots))
    await db.commit()


async def _team(client, db, **body):
    await _roomy_host(db)
    team = await _new(client, db, models=[SONNET, OPUS], **body)
    await _running(db, team["id"])
    return team


def _leads(n, what="Group"):
    return [{"task": f"{what} {i} brief", "model": M, "role": "lead"} for i in range(1, n + 1)]


def _workers(who, n):
    return [{"task": f"{who} part {j}", "model": M} for j in range(1, n + 1)]


async def _grow(client, db, team, proposer, entries):
    """One proposal by `proposer`, started by the owner's press."""
    head = await _member_head(db, team["id"], proposer)
    res = await _propose_as(client, head, entries)
    assert not res.get("isError"), text_of(res)
    await _accept(client, team, await _pending(db, proposer))
    await _running(db, team["id"])


async def _deep_tree(client, db, layout=SMALL, auto_start=False):
    """A started tree of `layout`, every proposal pressed by hand."""
    team = await _team(client, db, layout=layout, auto_start=auto_start)
    first = _leads(layout["sub_leads"]) + _workers("Lead", layout["lead_workers"])
    await _grow(client, db, team, "Lead", first)
    for i in range(1, layout["sub_leads"] + 1):
        sub = f"L{i}"
        await _grow(client, db, team, sub, _leads(layout["group_leads"], f"{sub} group") + _workers(sub, layout["workers_each"]))
        for g in range(1, layout["group_leads"] + 1):
            if layout["group_workers"]:
                await _grow(client, db, team, f"{sub}·G{g}", _workers(f"{sub}·G{g}", layout["group_workers"]))
    return team


# -- labels, channels and the layout (no database) ----------------------------------------------------


def test_labels_of_the_third_level():
    t = teams_mod
    assert [t.lead_of(x) for x in ("Lead", "W1", "L2", "L2·W3", "L2·G1", "L2·G1·W3")] == [None, "Lead", "Lead", "L2", "L2", "L2·G1"]
    assert [t.lead_level(x) for x in ("Lead", "W1", "L2", "L2·W3", "L2·G1", "L2·G1·W3")] == [0, None, 1, None, 2, None]
    assert [t.group_of(x) for x in ("L2·G1", "L2·G1·W3")] == ["L2·G1", "L2·G1"]
    assert t.channels_of("L2·G1") == {"L2", "L2·G1"}  # with its sub-Lead, and its own
    assert t.channels_of("L2·G1·W3") == {"L2·G1"}
    assert t.parse_channel("#L2·G1") == "L2·G1" == t.parse_channel("l2-g1") == t.parse_channel("L2G1")
    with pytest.raises(ValueError):
        t.parse_channel("#L2·G1·W1")
    mixed = ["L1·G1·W2", "L1·W1", "L1·G1", "L2", "Lead", "W1", "L1", "L1·G2", "L1·G1·W1"]
    assert sorted(mixed, key=t._order) == ["Lead", "W1", "L1", "L1·W1", "L1·G1", "L1·G1·W1", "L1·G1·W2", "L1·G2", "L2"]
    known = ["Lead", "W2", "L1", "L1·G1", "L1·G1·W2"]
    assert t.mentions("@l1-g1-w2 then @L1.G1. and @W2.", known) == ["L1·G1·W2", "L1·G1", "W2"]
    assert t.label_key("L1·G1·W2") == t.label_key("l1-g1-w2") == "l1g1w2"


def test_the_full_experimental_tree_is_52():
    lay = teams_mod.clean_layout(FULL)
    assert lay == {**FULL, "gpu": False}
    assert teams_mod.layout_size(lay) == 52 == teams_mod.DEEP_MAX
    assert teams_mod.TREE_MAX == 16
    assert teams_mod.layout_text(lay) == (
        "3 sub-Leads with 3 workers and 3 group Leads each, 3 workers under each group Lead and 3 workers under the Lead "
        "(52 computers)"
    )
    assert teams_mod.layout_text(teams_mod.clean_layout({"sub_leads": 2, "group_leads": 2, "group_workers": 3})) == (
        "2 sub-Leads with 2 group Leads each, 3 workers under each group Lead (19 computers)"
    )


def test_a_layout_without_group_leads_is_kept_as_it_always_was():
    assert teams_mod.clean_layout({"sub_leads": 3, "workers_each": 3, "group_leads": 0, "group_workers": 0}) == {
        "sub_leads": 3, "workers_each": 3, "lead_workers": 0, "gpu": False,
    }
    for bad in ({"sub_leads": 1, "group_leads": 4}, {"sub_leads": 0, "group_leads": 1}, {"sub_leads": 1, "group_workers": 2},
                {"sub_leads": 1, "group_leads": True}, {"sub_leads": 1, "group_leads": 1, "group_workers": -1}):
        with pytest.raises(Exception):
            teams_mod.clean_layout(bad)


def test_the_hosted_edition_refuses_group_leads(monkeypatch):
    monkeypatch.setattr(teams_mod.ext, "loaded", "hosted")
    with pytest.raises(Exception) as e:
        teams_mod.clean_layout(FULL)
    assert e.value.status_code == 422 and "experimental" in e.value.detail
    assert teams_mod.clean_layout({"sub_leads": 3, "workers_each": 3})["sub_leads"] == 3  # the two-level shape as before
    assert teams_mod.pc_computers() is None


# -- size: the setting, the choice and the PC -----------------------------------------------------------


async def test_a_team_with_the_choice_may_be_52_and_one_without_stays_at_16(client, db, hub):
    deep = await _team(client, db, layout=FULL)
    feed = await _feed(client, deep["id"])
    assert feed["layout"] == {**FULL, "gpu": False}
    assert feed["seats"] == {"used": 1, "max": 52}
    assert feed["layout_text"].endswith("(52 computers)")
    assert feed["limits"] == {"pc": 60, "plain": 16, "deep": 52}
    plain = await _new(client, db, models=[SONNET], layout={"sub_leads": 3, "workers_each": 3, "lead_workers": 3})
    assert (await _feed(client, plain["id"]))["seats"]["max"] == 16
    bare = await _new(client, db, models=[SONNET])
    assert (await _feed(client, bare["id"]))["seats"]["max"] == 16


async def test_a_team_is_never_bigger_than_the_pc_runs_at_once(client, db, hub, monkeypatch):
    await _roomy_host(db)
    monkeypatch.setattr(settings, "max_cpu_runs", 6)
    r = await client.post("/teams", json={"layout": FULL, "models": [SONNET]}, headers=H)
    assert r.status_code == 422
    assert r.json()["detail"] == "this layout needs 52 computers: this PC can run at most 6 at once. Choose a smaller team."
    r = await client.post("/teams", json={"layout": {"sub_leads": 2, "workers_each": 3}, "models": [SONNET]}, headers=H)
    assert r.status_code == 422 and "this PC can run at most 6 at once" in r.json()["detail"]  # 9 computers, no group Leads
    ok = await client.post("/teams", json={"layout": {"sub_leads": 1, "group_leads": 1, "group_workers": 2}, "models": [SONNET]}, headers=H)
    assert ok.status_code == 201, ok.text  # 5 computers
    assert (await _feed(client, ok.json()["id"]))["limits"] == {"pc": 6, "plain": 6, "deep": 6}


async def test_the_setting_still_caps_a_team_below_the_pc(client, db, hub, monkeypatch):
    await _roomy_host(db)
    monkeypatch.setattr(settings, "team_max_seats", 30)
    r = await client.post("/teams", json={"layout": FULL, "models": [SONNET]}, headers=H)
    assert r.status_code == 422 and "a team can have at most 30" in r.json()["detail"]


async def test_no_more_computers_start_than_the_pc_runs_at_once(client, db, hub, monkeypatch):
    team = await _team(client, db)
    monkeypatch.setattr(settings, "max_cpu_runs", 3)
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, _workers("Lead", 3))
    assert res["isError"]
    assert "this PC can run at most 3 computers at once, and the team has 1 running: at most 2 more can start now" in text_of(res)
    assert not (await _propose_as(client, lead, _workers("Lead", 2))).get("isError")
    monkeypatch.setattr(settings, "max_cpu_runs", 2)  # checked again at the press
    r = await _accept(client, team, await _pending(db, "Lead"), status=409)
    assert "this PC can run at most 2 computers at once" in r["detail"]


async def test_start_team_takes_the_experimental_layout(client, db, hub, monkeypatch):
    await _roomy_host(db)
    _, auth = await _token(db, "a@example.com")
    res = await mcall(client, auth, "start_team", {"name": "Big", "layout": FULL})
    assert not res.get("isError"), text_of(res)
    out = json.loads(text_of(res))
    assert "3 group Leads each" in out["note"] and "(52 computers)" in out["note"]
    assert (await _feed(client, out["team_id"]))["layout"]["group_leads"] == 3
    monkeypatch.setattr(settings, "max_cpu_runs", 6)
    bad = await mcall(client, auth, "start_team", {"name": "Too big", "layout": FULL})
    assert bad["isError"]
    assert "this layout needs 52 computers: this PC can run at most 6 at once. Choose a smaller team." in text_of(bad)


async def test_the_setup_panel_takes_the_experimental_layout(client, db, hub, monkeypatch):
    team = await _team(client, db)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": SMALL, "auto_start": False}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["layout"] == {**SMALL, "gpu": False}
    assert (await _feed(client, team["id"]))["seats"]["max"] == 52
    monkeypatch.setattr(settings, "max_cpu_runs", 6)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": FULL, "auto_start": False}, headers=H)
    assert r.status_code == 422 and "this PC can run at most 6 at once" in r.json()["detail"]


# -- proposals at the new level -------------------------------------------------------------------------


async def test_a_sub_lead_proposes_group_leads_and_a_group_lead_its_workers(client, db, hub):
    team = await _team(client, db, layout=SMALL, auto_start=False)
    await _grow(client, db, team, "Lead", _leads(1))
    l1 = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, l1, _leads(2, "Wheels") + _workers("L1", 1))
    assert not res.get("isError"), text_of(res)
    assert "Proposed 2 group Leads and 1 worker (L1·G1, L1·G2, L1·W1)" in json.loads(text_of(res))["message"]
    feed = await _feed(client, team["id"])
    assert any(m["text"] == "L1 proposes 2 group Leads and 1 worker" for m in feed["messages"])
    out = await _accept(client, team, await _pending(db, "L1"))
    assert [(m["label"], m["role"]) for m in out["members"]] == [("L1·G1", "sublead"), ("L1·G2", "sublead"), ("L1·W1", "worker")]
    pins = (await db.execute(select(TeamPin).where(TeamPin.channel == "L1").order_by(TeamPin.id))).scalars().all()
    assert pins[0].text == "L1·G1 (Sonnet 5.5, group Lead): Wheels 1 brief"
    l1_id = (await db.execute(select(Run.id).where(Run.team_label == "L1"))).scalar_one()
    notes = (await db.execute(select(RunEvent).where(RunEvent.run_id == l1_id, RunEvent.kind == "user_message"))).scalars().all()
    assert any("Each group Lead proposes its own workers" in n.payload["text"] and "#L1" in n.payload["text"] for n in notes)
    await _running(db, team["id"])
    g1 = await _member_head(db, team["id"], "L1·G1")
    res = await _propose_as(client, g1, _workers("L1·G1", 2))
    assert not res.get("isError") and "(L1·G1·W1, L1·G1·W2)" in json.loads(text_of(res))["message"]
    out = await _accept(client, team, await _pending(db, "L1·G1"))
    assert [(m["label"], m["role"]) for m in out["members"]] == [("L1·G1·W1", "worker"), ("L1·G1·W2", "worker")]
    pins = (await db.execute(select(TeamPin).where(TeamPin.channel == "L1·G1"))).scalars().all()
    assert [p.text for p in pins] == ["L1·G1·W1 (Sonnet 5.5): L1·G1 part 1", "L1·G1·W2 (Sonnet 5.5): L1·G1 part 2"]
    feed = await _feed(client, team["id"])
    assert {m["label"]: m["group"] for m in feed["members"]} == {
        "Lead": None, "L1": "L1", "L1·W1": "L1", "L1·G1": "L1·G1", "L1·G1·W1": "L1·G1", "L1·G1·W2": "L1·G1", "L1·G2": "L1·G2",
    }
    assert [p["proposer"] for p in feed["proposals"]] == ["Lead", "L1", "L1·G1"]


async def test_groups_stay_at_three_and_there_is_no_fourth_level(client, db, hub):
    team = await _team(client, db, layout=FULL, auto_start=False)
    await _grow(client, db, team, "Lead", _leads(1))
    await _grow(client, db, team, "L1", _leads(1, "Body"))
    l1 = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, l1, _leads(3, "More"))
    assert res["isError"] and "L1 can have at most 3 group Leads: it has 1" in text_of(res)
    res = await _propose_as(client, l1, [{"task": "g", "model": M, "role": "lead", "gpu": True}])
    assert res["isError"] and "GPU is for a worker, not a group Lead" in text_of(res)
    g1 = await _member_head(db, team["id"], "L1·G1")
    res = await _propose_as(client, g1, _leads(1, "Deeper"))
    assert res["isError"] and "a group Lead proposes workers only" in text_of(res)
    res = await _propose_as(client, g1, _workers("L1·G1", 4))
    assert res["isError"] and "L1·G1 can have at most 3 workers of its own" in text_of(res)


async def test_a_team_without_the_choice_has_no_group_leads(client, db, hub):
    team = await _team(client, db, layout={"sub_leads": 1, "workers_each": 3}, auto_start=False)
    await _grow(client, db, team, "Lead", _leads(1))
    l1 = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, l1, _leads(1))
    assert res["isError"] and "only the main Lead proposes sub-Leads" in text_of(res)


async def test_the_full_tree_of_52_starts(client, db, hub):
    team = await _deep_tree(client, db, FULL)
    labels = await _labels(db, team["id"])
    assert len(labels) == 52 and len(hub.sent(StartRun)) == 52
    assert sum(1 for role in labels.values() if role == "sublead") == 12  # 3 sub-Leads and 9 group Leads
    ordered = sorted(labels, key=teams_mod._order)
    assert ordered[:8] == ["Lead", "W1", "W2", "W3", "L1", "L1·W1", "L1·W2", "L1·W3"]
    assert ordered[8:13] == ["L1·G1", "L1·G1·W1", "L1·G1·W2", "L1·G1·W3", "L1·G2"] and ordered[-1] == "L3·G3·W3"
    feed = await _feed(client, team["id"])
    assert feed["seats"] == {"used": 52, "max": 52}
    assert len(feed["proposals"]) == 13  # the Lead's, 3 sub-Leads' and 9 group Leads'
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, [{"task": "more", "model": M}])
    assert res["isError"] and "no free seat" in text_of(res)


# -- who talks to whom ------------------------------------------------------------------------------------


async def _receivers(db, text):
    msg = (await db.execute(select(TeamMessage).where(TeamMessage.text == text))).scalar_one()
    labels = (
        await db.execute(select(Run.team_label).join(TeamReceipt, TeamReceipt.run_id == Run.id).where(TeamReceipt.message_id == msg.id))
    ).scalars().all()
    await db.commit()
    return msg.channel, sorted(labels)


async def test_a_group_leads_channel_and_its_way_up(client, db, hub):
    team = await _deep_tree(client, db)
    w = await _member_head(db, team["id"], "L1·G1·W1")
    res = await mcall(client, w, "team_post", {"text": "hub done @l1-g1-w2"})
    assert "Posted in #L1·G1 for L1·G1, L1·G1·W2" in text_of(res)
    assert await _receivers(db, "hub done @l1-g1-w2") == ("L1·G1", ["L1·G1", "L1·G1·W2"])
    g1 = await _member_head(db, team["id"], "L1·G1")
    await mcall(client, g1, "team_post", {"text": "group plan"})  # a group Lead posts in its own channel by default
    assert await _receivers(db, "group plan") == ("L1·G1", ["L1·G1·W1", "L1·G1·W2"])
    await mcall(client, g1, "team_post", {"text": "report up", "channel": "#L1"})  # up: its sub-Lead's channel
    assert await _receivers(db, "report up") == ("L1", ["L1", "L1·G2", "L1·W1"])
    res = await mcall(client, g1, "team_post", {"text": "x", "channel": "#team"})
    assert res["isError"] and "you can use #L1 and #L1·G1 only" in text_of(res)
    assert not (await mcall(client, g1, "team_send", {"to": "L1", "text": "result"})).get("isError")
    res = await mcall(client, g1, "team_send", {"to": "Lead", "text": "hi"})
    assert res["isError"] and "your sub-Lead L1" in text_of(res)
    res = await mcall(client, w, "team_send", {"to": "Lead", "text": "hi"})
    assert res["isError"] and "your group Lead L1·G1" in text_of(res)
    res = await mcall(client, w, "team_send", {"to": "L1·G2·W1", "text": "hi"})
    assert res["isError"] and "another group" in text_of(res)
    res = await mcall(client, w, "team_post", {"text": "x", "channel": "#L1"})
    assert res["isError"] and "you can use #L1·G1 only" in text_of(res)
    feed = await _feed(client, team["id"])
    assert next(m for m in feed["messages"] if m["text"] == "group plan")["to"] == "#L1·G1"
    assert next(m for m in feed["messages"] if m["text"] == "hub done @l1-g1-w2")["mentions"] == ["L1·G1·W2"]


async def test_pins_and_the_owner_in_a_group_leads_channel(client, db, hub):
    team = await _deep_tree(client, db)
    g1 = await _member_head(db, team["id"], "L1·G1")
    assert "in #L1·G1" in text_of(await mcall(client, g1, "team_pin", {"text": "G1 decision"}))
    res = await mcall(client, g1, "team_pin", {"text": "x", "channel": "#L1"})
    assert res["isError"] and "own channel #L1·G1" in text_of(res)
    w = await _member_head(db, team["id"], "L1·G1·W1")
    got = text_of(await mcall(client, w, "team_pins"))
    assert "G1 decision" in got and "Pins on top of #L1·G1" in got
    r = await client.post(f"/teams/{team['id']}/messages", json={"text": "G1: faster", "channel": "#L1·G1"}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["to"] == "#L1·G1" and sorted(r.json()["members"]) == ["L1·G1", "L1·G1·W1", "L1·G1·W2"]
    r = await client.post(f"/teams/{team['id']}/messages", json={"text": "x", "channel": "#L1·G3"}, headers=H)
    assert r.status_code == 422
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads((await mcall(client, lead, "team_status", {"channel": "#L1·G1"}))["content"][-1]["text"])
    assert out["channel"] == "#L1·G1" and [m["label"] for m in out["members"]] == ["L1·G1", "L1·G1·W1", "L1·G1·W2"]


async def test_each_lead_watches_everyone_below_it(client, db, hub):
    team = await _deep_tree(client, db)
    runs = {label: rid for label, rid in (await db.execute(select(Run.team_label, Run.id).where(Run.team_id == uuid.UUID(team["id"])))).all()}
    await db.commit()
    g1 = await _member_head(db, team["id"], "L1·G1")
    ok = await mcall(client, g1, "screenshot", {"run_id": str(runs["L1·G1·W1"])})
    assert "you use only your own computer" not in text_of(ok)
    no = await mcall(client, g1, "screenshot", {"run_id": str(runs["L1·G2·W1"])})
    assert no["isError"] and "you use only your own computer" in text_of(no)
    assert not (await mcall(client, g1, "worker_messages", {"label": "l1-g1-w1"})).get("isError")
    assert (await mcall(client, g1, "worker_messages", {"label": "L1·W1"}))["isError"]
    l1 = await _member_head(db, team["id"], "L1")
    assert not (await mcall(client, l1, "worker_messages", {"label": "L1·G2"})).get("isError")  # its group Lead
    ok = await mcall(client, l1, "screenshot", {"run_id": str(runs["L1·G2·W1"])})  # and that group Lead's worker
    assert "you use only your own computer" not in text_of(ok)
    res = await mcall(client, g1, "deliver", {"files": ["/home/agent/output/a.txt"]})
    assert res["isError"] and "send yours to L1" in text_of(res)


# -- auto start at the new level ----------------------------------------------------------------------------


def _m(label, role="worker"):
    return {"label": label, "role": role, "task": f"{label} task", "gpu": False}


def _e(label, role=None):
    return {"label": label, "task": f"{label} part", "model": M, "gpu": False, **({"role": role} if role else {})}


DEEP_SETUP = {"sub_leads": 2, "workers_each": 1, "lead_workers": 0, "gpu": False, "group_leads": 2, "group_workers": 3, "auto_start": True}
MODELS = [OPUS, SONNET]


def test_fit_rules_of_the_third_level():
    members = [_m("Lead", "lead"), _m("L1", "sublead")]
    fit = auto.check(DEEP_SETUP, members, [_e("L1·G1", "lead"), _e("L1·G2", "lead"), _e("L1·W1")], "L1", 52, MODELS)
    assert fit.ok, fit.why
    fit = auto.check(DEEP_SETUP, members + [_m("L1·G1", "sublead"), _m("L1·G2", "sublead")], [_e("L1·G3", "lead")], "L1", 52, MODELS)
    assert not fit.ok and "L1 already has all 2 group Leads of the set-up" in fit.why and not fit.full
    assert "What fits now: up to 1 worker in your group." in fit.why
    fit = auto.check(DEEP_SETUP, members + [_m("L1·G1", "sublead")], [_e("L1·G1·W1"), _e("L1·G1·W2"), _e("L1·G1·W3")], "L1·G1", 52, MODELS)
    assert fit.ok, fit.why
    four = [_e(f"L1·G1·W{i}") for i in range(1, 5)]
    fit = auto.check(DEEP_SETUP, members + [_m("L1·G1", "sublead")], four, "L1·G1", 52, MODELS)
    assert not fit.ok and "L1·G1 has 0 of 3 workers in the set-up: propose at most 3 more" in fit.why
    plain = {"sub_leads": 2, "workers_each": 1, "lead_workers": 0, "gpu": False, "auto_start": True}
    fit = auto.check(plain, members, [_e("L1·G1", "lead")], "L1", 13, MODELS)  # never reached by a proposal: refused before
    assert not fit.ok and "the set-up gives L1 no group Leads" in fit.why


def test_room_of_the_third_level():
    members = [_m("Lead", "lead"), _m("L1", "sublead"), _m("L1·W1"), _m("L1·G1", "sublead"), _m("L1·G1·W1"), _m("L2", "sublead")]
    room = auto.room(DEEP_SETUP, members, 52, MODELS)
    assert room["seats_left"] == 21 - 6 and room["sub_leads_left"] == 0
    assert room["group_leads_left"] == {"L1": 1, "L2": 2}
    assert room["group_workers_left"] == {"L1": 0, "L1·G1": 2, "L2": 1}
    plain = auto.room({"sub_leads": 2, "workers_each": 3, "lead_workers": 0, "gpu": False}, members[:3], 13, MODELS)
    assert "group_leads_left" not in plain and plain["group_workers_left"] == {"L1": 2}


async def test_a_whole_experimental_tree_starts_with_no_press(client, db, hub):
    team = await _team(client, db, layout=SMALL)  # auto start is on with a layout
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads(text_of(await _propose_as(client, lead, _leads(1))))
    assert out["started"] == ["L1"]
    await _running(db, team["id"])
    l1 = await _member_head(db, team["id"], "L1")
    out = json.loads(text_of(await _propose_as(client, l1, _leads(2, "Wheels") + _workers("L1", 1))))
    assert out["started"] == ["L1·G1", "L1·G2", "L1·W1"]
    assert "Each group Lead proposes its own workers; those that fit the set-up start at once too." in out["message"]
    await _running(db, team["id"])
    for g in ("L1·G1", "L1·G2"):
        head = await _member_head(db, team["id"], g)
        out = json.loads(text_of(await _propose_as(client, head, _workers(g, 2))))
        assert out["started"] == [f"{g}·W1", f"{g}·W2"]
    assert len(await _labels(db, team["id"])) == 9 == len(hub.sent(StartRun))
    out = json.loads(text_of(await _propose_as(client, l1, _leads(1, "Extra"))))
    assert "started" not in out and "L1 already has all 2 group Leads of the set-up" in out["message"]
    status = json.loads((await mcall(client, lead, "team_status"))["content"][-1]["text"])
    assert status["room"]["group_leads_left"] == {"L1": 0} and status["room"]["seats_left"] == 0


# -- what the agents are told ---------------------------------------------------------------------------------


def test_a_group_lead_is_told_its_place(monkeypatch):
    member = mcp.Member(run_id=uuid.uuid4(), team_id=uuid.uuid4(), label="L2·G1", role="sublead")
    text = mcp.team_instructions(member)
    assert "You are a group Lead: you lead your own group, channel #L2·G1, under the sub-Lead L2." in text
    assert "report to L2 with team_send to L2 or a team_post with channel #L2" in text
    sub = mcp.team_instructions(mcp.Member(run_id=uuid.uuid4(), team_id=uuid.uuid4(), label="L2", role="sublead"))
    assert "You are a sub-Lead: you lead your own group, channel #L2, under the main Lead." in sub
    assert "group Leads (role lead)" in sub  # open edition: a sub-Lead hears of the experimental level
    worker = mcp.team_instructions(mcp.Member(run_id=uuid.uuid4(), team_id=uuid.uuid4(), label="L2·G1·W1", role="worker"))
    assert "Your Lead is the group Lead L2·G1" in worker


def test_the_tool_texts_name_the_third_level_in_the_open_edition_only(monkeypatch):
    names = {t["name"]: t for t in mcp.team_tools()}
    assert "group Lead" in names["propose_workers"]["description"]
    assert "#L1·G1" in names["team_post"]["inputSchema"]["properties"]["channel"]["description"]
    start = mcp.start_team_tool()
    assert "group_leads" in start["inputSchema"]["properties"]["layout"]["properties"]
    assert "52" in start["inputSchema"]["properties"]["layout"]["description"]
    monkeypatch.setattr(teams_mod.ext, "loaded", "hosted")
    hosted = {t["name"]: t for t in mcp.team_tools()}
    assert hosted["propose_workers"] == mcp.PROPOSE_TOOL and "group Lead" not in json.dumps(hosted)
    assert mcp.start_team_tool() == mcp.START_TEAM_TOOL and "group" not in json.dumps(mcp.START_TEAM_TOOL)
    sub = mcp.team_instructions(mcp.Member(run_id=uuid.uuid4(), team_id=uuid.uuid4(), label="L2", role="sublead"))
    assert "group Lead" not in sub


# -- the Start a team form's numbers ---------------------------------------------------------------------------


async def test_the_start_a_team_form_reads_this_pcs_limits(client, db, monkeypatch):
    r = await client.get("/local/team-limits", headers=H)
    assert r.status_code == 200 and r.json() == {"pc": 60, "plain": 16, "deep": 52}
    monkeypatch.setattr(settings, "max_cpu_runs", 6)
    assert (await client.get("/local/team-limits", headers=H)).json() == {"pc": 6, "plain": 6, "deep": 6}
    monkeypatch.setattr(settings, "max_cpu_runs", 0)  # not set: only the team setting counts
    assert (await client.get("/local/team-limits", headers=H)).json() == {"pc": None, "plain": 16, "deep": 52}
