"""Team layouts (docs/superpowers/specs/2026-12-19-team-gpu-and-layouts-design.md Part 2): a main Lead, up to 3
sub-Leads with up to 3 workers each and up to 3 workers of the Lead's own, at most min(team_max_seats, the owner's live
limit) computers. Each Lead proposes and the owner starts each proposal (A5 at every level). Each sub-Lead's group talks
in its own channel."""

import json
import uuid

import pytest
from sqlalchemy import select

from api import teams as teams_mod
from core.hostproto import StartRun
from core.settings import settings
from db.models import Run, RunEvent, TeamMessage, TeamPin, TeamProposal, TeamReceipt
from tests.api.test_mcp import FakeHub, _settings, _token, hub, rpc, text_of  # noqa: F401  (fixtures)
from tests.api.test_teams_v2 import (  # noqa: F401  (fixtures)
    H, OPUS, SONNET, _big_host, _feed, _lead_head, _new, _running, _teams_on, mcall,
)

M = SONNET["id"]


@pytest.fixture(autouse=True)
def _big_limit(monkeypatch):
    """A 13-computer team needs room for 13 CPU computers across the hosts (the open edition has no per-user limit)."""
    monkeypatch.setattr(settings, "max_cpu_runs", 20)
    monkeypatch.setattr(settings, "external_gpu", True)  # a layout may give one worker a GPU


async def _bigger_host(db):
    from db.models import Host
    from sqlalchemy import update

    await _big_host(db)
    await db.execute(update(Host).values(total_slots=20))
    await db.commit()


async def _team(client, db, **body):
    await _bigger_host(db)
    team = await _new(client, db, models=[SONNET, OPUS], **body)
    await _running(db, team["id"])
    return team


async def _member_head(db, team_id, label):
    _, auth = await _token(db, "a@example.com")
    rid = (await db.execute(select(Run.id).where(Run.team_id == uuid.UUID(team_id), Run.team_label == label))).scalar_one()
    await db.commit()
    return {**auth, "X-ScrutifAI-Member": str(rid)}


async def _propose_as(client, head, workers, note="why"):
    return await mcall(client, head, "propose_workers", {"workers": workers, "note": note})


async def _pending(db, proposer):
    pid = (
        await db.execute(select(TeamProposal.id).where(TeamProposal.status == "pending", TeamProposal.proposer == proposer))
    ).scalar_one()
    await db.commit()
    return str(pid)


async def _accept(client, team, pid, status=200):
    r = await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)
    assert r.status_code == status, r.text
    return r.json()


async def _labels(db, team_id):
    rows = (await db.execute(select(Run.team_label, Run.team_role).where(Run.team_id == uuid.UUID(team_id)))).all()
    await db.commit()
    return {label: role for label, role in rows}


async def _tree(client, db, subs=3, each=3, own=0):
    """A started tree: the Lead's proposal of `subs` sub-Leads (and `own` workers) accepted, then each sub-Lead's
    proposal of `each` workers accepted."""
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    entries = [{"task": f"Group {i} brief", "model": M, "role": "lead"} for i in range(1, subs + 1)]
    entries += [{"task": f"Lead's own work {i}", "model": M} for i in range(1, own + 1)]
    assert not (await _propose_as(client, lead, entries)).get("isError")
    await _accept(client, team, await _pending(db, "Lead"))
    await _running(db, team["id"])
    for i in range(1, subs + 1):
        if not each:
            continue
        head = await _member_head(db, team["id"], f"L{i}")
        res = await _propose_as(client, head, [{"task": f"L{i} part {j}", "model": M} for j in range(1, each + 1)])
        assert not res.get("isError"), res
        await _accept(client, team, await _pending(db, f"L{i}"))
    await _running(db, team["id"])
    return team


# -- helpers ---------------------------------------------------------------------------------------


def test_labels_and_groups():
    assert teams_mod.label_key("L1·W1") == teams_mod.label_key("l1-w1") == teams_mod.label_key("L1.W1") == "l1w1"
    assert [teams_mod.group_of(x) for x in ("Lead", "W1", "L2", "L2·W3")] == [None, None, "L2", "L2"]
    assert teams_mod.channels_of("Lead") == {None} == teams_mod.channels_of("W2")
    assert teams_mod.channels_of("L1") == {None, "L1"}
    assert teams_mod.channels_of("L1·W2") == {"L1"}
    assert teams_mod.parse_channel("#L2") == "L2" == teams_mod.parse_channel("l2")
    assert teams_mod.parse_channel("#team") is None
    with pytest.raises(ValueError):
        teams_mod.parse_channel("#L9x")
    order = ["L1·W1", "W2", "L2", "Lead", "L1", "W1"]
    assert sorted(order, key=teams_mod._order) == ["Lead", "W1", "W2", "L1", "L1·W1", "L2"]
    assert teams_mod.mentions("@l1-w1 and @W2. and @L1", ["Lead", "W2", "L1", "L1·W1"]) == ["L1·W1", "W2", "L1"]


def test_layout_text_and_size():
    lay = teams_mod.clean_layout({"sub_leads": 3, "workers_each": 3})
    assert lay == {"sub_leads": 3, "workers_each": 3, "lead_workers": 0, "gpu": False}
    assert teams_mod.layout_size(lay) == 13
    assert teams_mod.layout_text(lay) == "3 sub-Leads with 3 workers each (13 computers)"
    assert teams_mod.layout_text({"sub_leads": 0, "workers_each": 0, "lead_workers": 2, "gpu": True}) == (
        "2 workers under the Lead, one worker with a GPU (3 computers)"
    )
    for bad in ({"sub_leads": 4}, {"sub_leads": 1, "workers_each": -1}, {"nope": 1}, {"gpu": "yes"}, [1], {"workers_each": 2}):
        with pytest.raises(Exception):
            teams_mod.clean_layout(bad)


# -- layout and seats -------------------------------------------------------------------------------


async def test_layout_validated_and_kept(client, db, hub):
    team = await _team(client, db, layout={"sub_leads": 3, "workers_each": 3})
    feed = await _feed(client, team["id"])
    assert feed["layout"] == {"sub_leads": 3, "workers_each": 3, "lead_workers": 0, "gpu": False}
    assert feed["seats"] == {"used": 1, "max": 13}
    r = await client.post("/teams", json={"layout": {"sub_leads": 5}}, headers=H)
    assert r.status_code == 422
    lead = await _member_head(db, team["id"], "Lead")
    status = json.loads(text_of(await mcall(client, lead, "team_status")))
    assert status["layout"] == "3 sub-Leads with 3 workers each (13 computers)"


async def test_start_team_takes_a_layout(client, db, hub):
    await _bigger_host(db)
    _, auth = await _token(db, "a@example.com")
    res = await mcall(client, auth, "start_team", {"name": "Car", "layout": {"sub_leads": 3, "workers_each": 3}})
    assert not res.get("isError"), res
    out = json.loads(text_of(res))
    assert "3 sub-Leads with 3 workers each (13 computers)" in out["note"]
    feed = await _feed(client, out["team_id"])
    assert feed["layout"]["sub_leads"] == 3
    bad = await mcall(client, auth, "start_team", {"layout": {"sub_leads": 9}})
    assert bad["isError"]


async def test_flat_team_feed_unchanged(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, [{"task": "a", "model": M}, {"task": "b", "model": M}])
    feed = await _feed(client, team["id"])
    assert feed["proposal"]["proposer"] == "Lead" and feed["proposals"] == [feed["proposal"]]
    assert [w["label"] for w in feed["proposal"]["workers"]] == ["W1", "W2"]
    assert "role" not in feed["proposal"]["workers"][0]
    await _accept(client, team, feed["proposal"]["id"])
    feed = await _feed(client, team["id"])
    assert [(m["label"], m["role"], m["group"]) for m in feed["members"]] == [
        ("Lead", "lead", None), ("W1", "worker", None), ("W2", "worker", None),
    ]
    assert {p["channel"] for p in feed["pins"]} == {"#team"}


# -- sub-Leads and their proposals --------------------------------------------------------------------


async def test_lead_proposes_sub_leads_and_workers(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, [
        {"task": "Body team brief", "model": OPUS["id"], "role": "lead"},
        {"task": "Own check", "model": M},
        {"task": "Wheels team brief", "model": M, "role": "lead"},
    ])
    assert not res.get("isError") and "(L1, W1, L2)" in text_of(res)
    feed = await _feed(client, team["id"])
    assert [(w["label"], w.get("role", "worker")) for w in feed["proposal"]["workers"]] == [
        ("L1", "lead"), ("W1", "worker"), ("L2", "lead"),
    ]
    assert any(m["text"] == "Lead proposes 2 sub-Leads and 1 worker" for m in feed["messages"])
    assert len(hub.sent(StartRun)) == 1  # A5
    out = await _accept(client, team, feed["proposal"]["id"])
    assert [(m["label"], m["role"]) for m in out["members"]] == [("L1", "sublead"), ("W1", "worker"), ("L2", "sublead")]
    pins = [p.text for p in (await db.execute(select(TeamPin).order_by(TeamPin.id))).scalars()]
    assert pins[0] == "L1 (Opus 5.5, sub-Lead): Body team brief"
    runs = await _labels(db, team["id"])
    lead_id = (await db.execute(select(Run.id).where(Run.team_label == "Lead"))).scalar_one()
    [note] = (await db.execute(select(RunEvent).where(RunEvent.run_id == lead_id, RunEvent.kind == "user_message"))).scalars().all()
    assert "L1, W1, L2 are starting" in note.payload["text"] and "sub-Lead proposes its own workers" in note.payload["text"]
    assert runs == {"Lead": "lead", "L1": "sublead", "W1": "worker", "L2": "sublead"}


async def test_sub_lead_proposes_its_own_workers(client, db, hub):
    team = await _tree(client, db, subs=1, each=0)
    l1 = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, l1, [{"task": "Front\nmore", "model": M, "gpu": True}, {"task": "Rear", "model": M}])
    assert not res.get("isError"), res
    feed = await _feed(client, team["id"])
    sub = next(p for p in feed["proposals"] if p["proposer"] == "L1")
    assert [w["label"] for w in sub["workers"]] == ["L1·W1", "L1·W2"]
    assert feed["proposal"]["proposer"] == "Lead" and feed["proposal"]["status"] == "accepted"
    out = await _accept(client, team, sub["id"])
    assert [(m["label"], m["role"], m["gpu"]) for m in out["members"]] == [("L1·W1", "worker", True), ("L1·W2", "worker", False)]
    pins = (await db.execute(select(TeamPin).where(TeamPin.channel == "L1"))).scalars().all()
    assert [p.text.splitlines()[0] for p in pins] == ["L1·W1 (Sonnet 5.5): Front", "L1·W2 (Sonnet 5.5): Rear"]
    l1_id = (await db.execute(select(Run.id).where(Run.team_label == "L1"))).scalar_one()
    notes = (await db.execute(select(RunEvent).where(RunEvent.run_id == l1_id, RunEvent.kind == "user_message"))).scalars().all()
    assert any("L1·W1, L1·W2 are starting" in n.payload["text"] and "#L1" in n.payload["text"] for n in notes)
    feed = await _feed(client, team["id"])
    assert {m["label"]: m["group"] for m in feed["members"]}["L1·W2"] == "L1"


async def test_sub_lead_cannot_propose_leads_or_past_three(client, db, hub):
    team = await _tree(client, db, subs=1, each=0)
    l1 = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, l1, [{"task": "x", "model": M, "role": "lead"}])
    assert res["isError"] and "only the main Lead proposes sub-Leads" in text_of(res)
    res = await _propose_as(client, l1, [{"task": f"t{i}", "model": M} for i in range(4)])
    assert res["isError"] and "at most 3 workers" in text_of(res)
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, [{"task": f"g{i}", "model": M, "role": "lead"} for i in range(3)])
    assert res["isError"] and "at most 3 sub-Leads" in text_of(res)
    res = await _propose_as(client, lead, [{"task": "g", "model": M, "role": "lead", "gpu": True}])
    assert res["isError"] and "GPU is for a worker" in text_of(res)


async def test_worker_cannot_propose(client, db, hub):
    team = await _tree(client, db, subs=1, each=1)
    w = await _member_head(db, team["id"], "L1·W1")
    res = await _propose_as(client, w, [{"task": "x", "model": M}])
    assert res["isError"] and "only the Lead" in text_of(res)


async def test_13_computer_tree(client, db, hub):
    team = await _tree(client, db, subs=3, each=3)
    labels = await _labels(db, team["id"])
    assert len(labels) == 13 and len(hub.sent(StartRun)) == 13
    assert sorted(labels, key=teams_mod._order) == [
        "Lead", "L1", "L1·W1", "L1·W2", "L1·W3", "L2", "L2·W1", "L2·W2", "L2·W3", "L3", "L3·W1", "L3·W2", "L3·W3",
    ]
    feed = await _feed(client, team["id"])
    assert feed["seats"] == {"used": 13, "max": 13}
    assert [p["proposer"] for p in feed["proposals"]] == ["Lead", "L1", "L2", "L3"]
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, [{"task": "more", "model": M}])
    assert res["isError"] and "no free seat" in text_of(res)


async def test_one_pending_per_proposer(client, db, hub):
    team = await _tree(client, db, subs=2, each=0)
    l1 = await _member_head(db, team["id"], "L1")
    l2 = await _member_head(db, team["id"], "L2")
    await _propose_as(client, l1, [{"task": "a", "model": M}])
    await _propose_as(client, l2, [{"task": "b", "model": M}])
    await _propose_as(client, l1, [{"task": "a2", "model": M}])
    rows = (await db.execute(select(TeamProposal.proposer, TeamProposal.status).where(TeamProposal.proposer != "Lead"))).all()
    assert sorted(rows) == [("L1", "pending"), ("L1", "replaced"), ("L2", "pending")]


# -- channels (L9, L10) -------------------------------------------------------------------------------


async def _receivers(db, text):
    msg = (await db.execute(select(TeamMessage).where(TeamMessage.text == text))).scalar_one()
    labels = (
        await db.execute(select(Run.team_label).join(TeamReceipt, TeamReceipt.run_id == Run.id).where(TeamReceipt.message_id == msg.id))
    ).scalars().all()
    await db.commit()
    return msg.channel, sorted(labels)


async def test_group_post_reaches_only_group(client, db, hub):
    team = await _tree(client, db, subs=2, each=2, own=1)
    w = await _member_head(db, team["id"], "L1·W1")
    res = await mcall(client, w, "team_post", {"text": "rear shell done @l1-w2"})
    assert "Posted in #L1 for L1, L1·W2" in text_of(res)
    assert await _receivers(db, "rear shell done @l1-w2") == ("L1", ["L1", "L1·W2"])
    l1 = await _member_head(db, team["id"], "L1")
    await mcall(client, l1, "team_post", {"text": "group plan"})  # a sub-Lead posts in its own channel by default
    assert await _receivers(db, "group plan") == ("L1", ["L1·W1", "L1·W2"])
    await mcall(client, l1, "team_post", {"text": "report up", "channel": "#team"})
    assert await _receivers(db, "report up") == (None, ["L2", "Lead", "W1"])
    feed = await _feed(client, team["id"])
    shown = next(m for m in feed["messages"] if m["text"] == "group plan")
    assert shown["to"] == "#L1"
    mentions = next(m for m in feed["messages"] if m["text"] == "rear shell done @l1-w2")["mentions"]
    assert mentions == ["L1·W2"]


async def test_main_lead_reads_every_channel(client, db, hub):
    team = await _tree(client, db, subs=2, each=1)
    w = await _member_head(db, team["id"], "L2·W1")
    await mcall(client, w, "team_post", {"text": "wheels ready"})
    lead = await _member_head(db, team["id"], "Lead")
    res = await mcall(client, lead, "team_status", {"channel": "#L2"})
    out = json.loads(res["content"][-1]["text"])  # after the owner block (the Start workers notes)
    assert out["channel"] == "#L2" and [m["label"] for m in out["members"]] == ["L2", "L2·W1"]
    assert any("L2·W1: wheels ready" in line for line in out["messages"])
    res = await mcall(client, lead, "team_post", {"text": "L2: hurry", "channel": "L2"})
    assert "Posted in #L2" in text_of(res)


async def test_worker_cannot_post_elsewhere(client, db, hub):
    team = await _tree(client, db, subs=2, each=1, own=1)
    w = await _member_head(db, team["id"], "L1·W1")
    for ch in ("#team", "#L2"):
        res = await mcall(client, w, "team_post", {"text": "x", "channel": ch})
        assert res["isError"] and "you can use #L1 only" in text_of(res), ch
    res = await mcall(client, w, "team_status", {"channel": "#L2"})
    assert res["isError"]
    res = await mcall(client, w, "team_send", {"to": "L2·W1", "text": "hi"})
    assert res["isError"] and "another group" in text_of(res)
    res = await mcall(client, w, "team_send", {"to": "Lead", "text": "hi"})
    assert res["isError"] and "your sub-Lead L1" in text_of(res)
    main_w = await _member_head(db, team["id"], "W1")
    res = await mcall(client, main_w, "team_post", {"text": "x", "channel": "#L1"})
    assert res["isError"] and "#team only" in text_of(res)
    res = await mcall(client, w, "team_post", {"text": "x", "channel": "#L7"})
    assert res["isError"] and "no #L7" in text_of(res)


async def test_pins_per_channel(client, db, hub):
    team = await _tree(client, db, subs=2, each=1)
    l1 = await _member_head(db, team["id"], "L1")
    assert "in #L1" in text_of(await mcall(client, l1, "team_pin", {"text": "L1 decision"}))
    res = await mcall(client, l1, "team_pin", {"text": "x", "channel": "#team"})
    assert res["isError"] and "own channel #L1" in text_of(res)
    lead = await _member_head(db, team["id"], "Lead")
    await mcall(client, lead, "team_pin", {"text": "Team decision"})
    w = await _member_head(db, team["id"], "L1·W1")
    got = text_of(await mcall(client, w, "team_pins"))
    assert "L1 decision" in got and "Team decision" not in got and "Pins on top of #L1" in got
    assert "Team decision" in text_of(await mcall(client, lead, "team_pins"))
    assert "L1 decision" in text_of(await mcall(client, lead, "team_pins", {"channel": "#L1"}))
    team_pin = (await db.execute(select(TeamPin.id).where(TeamPin.text == "Team decision"))).scalar_one()
    res = await mcall(client, l1, "team_unpin", {"pin_id": team_pin})
    assert res["isError"]
    feed = await _feed(client, team["id"])
    assert {p["text"]: p["channel"] for p in feed["pins"]}["L1 decision"] == "#L1"


async def test_owner_posts_in_a_group_channel(client, db, hub):
    team = await _tree(client, db, subs=2, each=1)
    r = await client.post(f"/teams/{team['id']}/messages", json={"text": "L1 group: faster", "channel": "#L1"}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["to"] == "#L1" and sorted(r.json()["members"]) == ["L1", "L1·W1"]
    feed = await _feed(client, team["id"])
    assert next(m for m in feed["messages"] if m["text"] == "L1 group: faster")["to"] == "#L1"
    r = await client.post(f"/teams/{team['id']}/messages", json={"text": "x", "channel": "#L3"}, headers=H)
    assert r.status_code == 422
    r = await client.post(f"/teams/{team['id']}/messages", json={"text": "all"}, headers=H)
    assert sorted(r.json()["members"]) == ["L1", "L2", "Lead"]


async def test_sub_lead_watches_and_reads_only_its_workers(client, db, hub):
    team = await _tree(client, db, subs=2, each=1)
    runs = {label: rid for label, rid in (await db.execute(select(Run.team_label, Run.id).where(Run.team_id == uuid.UUID(team["id"])))).all()}
    await db.commit()
    l1 = await _member_head(db, team["id"], "L1")
    ok = await mcall(client, l1, "screenshot", {"run_id": str(runs["L1·W1"])})
    assert "you use only your own computer" not in text_of(ok)
    no = await mcall(client, l1, "screenshot", {"run_id": str(runs["L2·W1"])})
    assert no["isError"] and "you use only your own computer" in text_of(no)
    assert not (await mcall(client, l1, "worker_messages", {"label": "l1-w1"})).get("isError")
    assert (await mcall(client, l1, "worker_messages", {"label": "L2·W1"}))["isError"]
    lead = await _member_head(db, team["id"], "Lead")
    assert not (await mcall(client, lead, "worker_messages", {"label": "L2"})).get("isError")
    assert not (await mcall(client, lead, "team_send", {"to": "L2·W1", "text": "direct"})).get("isError")
