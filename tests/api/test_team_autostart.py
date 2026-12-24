"""Team auto start through the API (docs/superpowers/specs/2026-12-21-team-autostart-design.md S1-S5): a team made
with a layout starts each proposal that fits at once; one that does not fit stays pending and its proposer is told what
fits. The fit rules themselves are in test_team_autostart_rules.py."""

import json
import uuid

import pytest
from sqlalchemy import select, update

from core.settings import settings
from db.models import Run, RunEvent, Team, TeamMessage, TeamProposal
from tests.api.test_mcp import FakeHub, _settings, _token, hub, rpc, text_of  # noqa: F401  (fixtures)
from tests.api.test_team_tree import _big_limit, _bigger_host, _labels, _member_head, _pending, _propose_as  # noqa: F401
from tests.api.test_teams_v2 import H, OPUS, SONNET, _feed, _new, _running, _teams_on, mcall  # noqa: F401

O, S = OPUS["id"], SONNET["id"]
LAYOUT = {"sub_leads": 2, "workers_each": 3, "lead_workers": 0, "gpu": True}


async def _team(client, db, **body):
    await _bigger_host(db)
    team = await _new(client, db, models=[SONNET, OPUS], **body)
    await _running(db, team["id"])
    return team


def _subs(n, model=O):
    return [{"task": f"Group {i} brief", "model": model, "role": "lead"} for i in range(1, n + 1)]


def _workers(group, n, start=1, model=O, gpu=()):
    return [{"task": f"{group} part {j}", "model": model, **({"gpu": True} if j in gpu else {})} for j in range(start, start + n)]


async def _statuses(db, team_id):
    rows = (await db.execute(select(TeamProposal.proposer, TeamProposal.status).where(TeamProposal.team_id == uuid.UUID(team_id)))).all()
    await db.commit()
    return rows


async def _lines(db, team_id):
    rows = (
        await db.execute(select(TeamMessage.text).where(TeamMessage.team_id == uuid.UUID(team_id), TeamMessage.sender == "system"))
    ).scalars().all()
    await db.commit()
    return list(rows)


async def _started_9(client, db):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    assert not (await _propose_as(client, lead, _subs(2))).get("isError")
    await _running(db, team["id"])
    for g in ("L1", "L2"):
        head = await _member_head(db, team["id"], g)
        assert not (await _propose_as(client, head, _workers(g, 3, gpu=(1,) if g == "L1" else ()))).get("isError")
    await _running(db, team["id"])
    return team


# -- S1 the switch ---------------------------------------------------------------------------------


async def test_layout_turns_auto_start_on(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    feed = await _feed(client, team["id"])
    assert feed["layout"] == LAYOUT  # the shape only, as before
    assert feed["setup"] == {"auto_start": True, "models": None}


async def test_auto_start_off_by_choice(client, db, hub):
    team = await _team(client, db, layout=LAYOUT, auto_start=False)
    assert (await _feed(client, team["id"]))["setup"]["auto_start"] is False
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads(text_of(await _propose_as(client, lead, _subs(2))))
    assert "started" not in out
    assert out["message"].startswith(
        "Proposed 2 sub-Leads (L1, L2). Now wait for the owner: they see the proposal on the team page and start the "
        "workers by pressing Start workers. You get a message when they start;"
    )
    assert "Auto start" not in out["message"]
    assert await _labels(db, team["id"]) == {"Lead": "lead"}
    assert [s for _, s in await _statuses(db, team["id"])] == ["pending"]


async def test_no_layout_no_auto_start(client, db, hub):
    team = await _team(client, db)
    assert (await _feed(client, team["id"]))["setup"] == {"auto_start": False, "models": None}
    r = await client.post("/teams", json={"auto_start": True}, headers=H)
    assert r.status_code == 422 and "layout" in r.text


async def test_models_kept_and_checked(client, db, hub):
    team = await _team(client, db, layout={**LAYOUT, "models": [O]})
    assert (await _feed(client, team["id"]))["setup"] == {"auto_start": True, "models": [O]}
    r = await client.post("/teams", json={"models": [SONNET], "layout": {**LAYOUT, "models": [O]}}, headers=H)
    assert r.status_code == 422 and "models" in r.text


async def test_team_made_before_counts_as_off(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    await db.execute(update(Team).where(Team.id == uuid.UUID(team["id"])).values(layout=dict(LAYOUT)))
    await db.commit()
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    assert await _labels(db, team["id"]) == {"Lead": "lead"}


# -- S2 starting at once ---------------------------------------------------------------------------


async def test_a_fitting_proposal_starts_at_once(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, _subs(2))
    assert not res.get("isError"), res
    out = json.loads(text_of(res))
    assert out["started"] == ["L1", "L2"]
    assert "started at once" in out["message"]
    assert await _labels(db, team["id"]) == {"Lead": "lead", "L1": "sublead", "L2": "sublead"}
    feed = await _feed(client, team["id"])
    assert feed["proposal"]["status"] == "accepted" and feed["proposal"]["auto"] is True
    assert any("Auto start" in line and "L1, L2" in line for line in await _lines(db, team["id"]))


async def test_whole_tree_starts_with_no_press(client, db, hub):
    team = await _started_9(client, db)
    labels = await _labels(db, team["id"])
    assert len(labels) == 9
    gpu = {m["label"]: m["gpu"] for m in (await _feed(client, team["id"]))["members"]}
    assert gpu["L1·W1"] is True and sum(gpu.values()) == 1
    assert all(s == "accepted" for _, s in await _statuses(db, team["id"]))


async def test_the_proposer_gets_no_second_note(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    lead_id = uuid.UUID(lead["X-ScrutifAI-Member"])
    notes = (await db.execute(select(RunEvent).where(RunEvent.run_id == lead_id, RunEvent.kind == "user_message"))).scalars().all()
    await db.commit()
    assert not any("pressed Start workers" in (e.payload or {}).get("text", "") for e in notes)


# -- S2 not fitting --------------------------------------------------------------------------------


async def test_over_the_structure_waits_and_says_what_fits(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    res = await _propose_as(client, lead, _subs(3))
    assert not res.get("isError")
    out = json.loads(text_of(res))
    assert out.get("started") is None
    assert "does not fit" in out["message"] and "at most 2" in out["message"] and "Propose again" in out["message"]
    assert await _labels(db, team["id"]) == {"Lead": "lead"}
    assert [s for _, s in await _statuses(db, team["id"])] == ["pending"]
    feed = await _feed(client, team["id"])
    assert feed["proposal"]["fit"]["ok"] is False and "at most 2" in feed["proposal"]["fit"]["why"]
    assert any("does not fit" in line for line in await _lines(db, team["id"]))
    # the owner can still press Start workers by hand
    r = await client.post(f"/teams/{team['id']}/proposals/{await _pending(db, 'Lead')}/accept", headers=H)
    assert r.status_code == 200, r.text
    assert len(await _labels(db, team["id"])) == 4


async def test_the_proposer_proposes_again_and_it_starts(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(3))
    out = json.loads(text_of(await _propose_as(client, lead, _subs(2))))
    assert out["started"] == ["L1", "L2"]
    assert sorted(s for _, s in await _statuses(db, team["id"])) == ["accepted", "replaced"]


async def test_wrong_model_waits(client, db, hub):
    team = await _team(client, db, layout={**LAYOUT, "models": [O]})
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads(text_of(await _propose_as(client, lead, _subs(2, model=S))))
    assert "Sonnet 5.5" in out["message"] and "allows only Opus 5.5" in out["message"]
    assert await _labels(db, team["id"]) == {"Lead": "lead"}


async def test_duplicate_proposal_does_not_start_twice(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(1))
    out = json.loads(text_of(await _propose_as(client, lead, _subs(1))))
    assert "same as L1" in out["message"]
    assert await _labels(db, team["id"]) == {"Lead": "lead", "L1": "sublead"}


async def test_a_full_group_is_told_nothing_more(client, db, hub):
    team = await _team(client, db, layout={**LAYOUT, "workers_each": 2})
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    await _running(db, team["id"])
    head = await _member_head(db, team["id"], "L1")
    assert json.loads(text_of(await _propose_as(client, head, _workers("L1", 2))))["started"] == ["L1·W1", "L1·W2"]
    out = json.loads(text_of(await _propose_as(client, head, _workers("L1", 1, start=9))))
    assert "full" in out["message"] and "Nothing more to propose" in out["message"]
    assert len(await _labels(db, team["id"])) == 5


async def test_a_proposal_after_the_team_is_full(client, db, hub, monkeypatch):
    team = await _started_9(client, db)
    monkeypatch.setattr(settings, "team_max_seats", 9)
    head = await _member_head(db, team["id"], "L2")
    res = await _propose_as(client, head, _workers("L2", 1, start=9))
    assert res.get("isError") and "no free seat" in text_of(res)
    assert len(await _labels(db, team["id"])) == 9


async def test_seats_below_the_layout(client, db, hub, monkeypatch):
    team = await _team(client, db, layout=LAYOUT)
    monkeypatch.setattr(settings, "team_max_seats", 3)
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads(text_of(await _propose_as(client, lead, _subs(2))))
    assert out.get("started") == ["L1", "L2"]
    head = await _member_head(db, team["id"], "L1")
    res = await _propose_as(client, head, _workers("L1", 1))
    assert res.get("isError") and "no free seat" in text_of(res)


async def test_gpu_past_the_set_up_starts_without(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    await _running(db, team["id"])
    head = await _member_head(db, team["id"], "L1")
    out = json.loads(text_of(await _propose_as(client, head, _workers("L1", 2, gpu=(1, 2)))))
    assert out["started"] == ["L1·W1", "L1·W2"]
    assert "L1·W2" in out["message"] and "without" in out["message"]
    gpu = {m["label"]: m["gpu"] for m in (await _feed(client, team["id"]))["members"]}
    assert gpu["L1·W1"] is True and gpu["L1·W2"] is False


async def test_a_failed_start_waits_for_the_owner(client, db, hub, monkeypatch):
    team = await _team(client, db, layout=LAYOUT)
    from api import teams as team_api
    from fastapi import HTTPException

    async def boom(*a, **k):
        raise HTTPException(503, "no host free")

    monkeypatch.setattr(team_api, "_start_member", boom)
    lead = await _member_head(db, team["id"], "Lead")
    out = json.loads(text_of(await _propose_as(client, lead, _subs(2))))
    assert out.get("started") is None and "could not start" in out["message"] and "owner" in out["message"]
    assert [s for _, s in await _statuses(db, team["id"])] == ["pending"]


# -- S4 the set-up from the page -------------------------------------------------------------------


async def test_setup_takes_no_token(client, db, hub):
    team = await _team(client, db)
    _, auth = await _token(db, "a@example.com")
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=auth)
    assert r.status_code == 401


async def test_setup_turns_on_and_starts_what_waits(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    assert await _labels(db, team["id"]) == {"Lead": "lead"}
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["started"] == ["L1", "L2"]
    feed = await _feed(client, team["id"])
    assert feed["layout"] == LAYOUT and feed["setup"]["auto_start"] is True
    assert len(await _labels(db, team["id"])) == 3
    # the Lead is told the set-up
    lead_id = uuid.UUID(lead["X-ScrutifAI-Member"])
    texts = [(e.payload or {}).get("text", "") for e in (
        await db.execute(select(RunEvent).where(RunEvent.run_id == lead_id, RunEvent.kind == "user_message"))
    ).scalars()]
    await db.commit()
    assert any("set-up" in t and "2 sub-Leads with 3 workers each" in t for t in texts)


async def test_setup_tells_a_misfit_proposer(client, db, hub):
    team = await _team(client, db)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(3))
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=H)
    assert r.status_code == 200 and r.json()["started"] == []
    lead_id = uuid.UUID(lead["X-ScrutifAI-Member"])
    texts = [(e.payload or {}).get("text", "") for e in (
        await db.execute(select(RunEvent).where(RunEvent.run_id == lead_id, RunEvent.kind == "user_message"))
    ).scalars()]
    await db.commit()
    assert any("does not fit" in t for t in texts)


async def test_setup_off_means_pressing_by_hand(client, db, hub):
    team = await _team(client, db, layout=LAYOUT)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": False}, headers=H)
    assert r.status_code == 200
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    assert await _labels(db, team["id"]) == {"Lead": "lead"}


async def test_setup_validated(client, db, hub, monkeypatch):
    team = await _team(client, db)
    for body in ({"layout": {"sub_leads": 9}, "auto_start": True}, {"auto_start": True},
                 {"layout": {**LAYOUT, "models": ["nope"]}, "auto_start": True}):
        r = await client.put(f"/teams/{team['id']}/setup", json=body, headers=H)
        assert r.status_code == 422, body
    monkeypatch.setattr(settings, "team_max_seats", 4)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=H)
    assert r.status_code == 422 and "9 computers" in r.text


# -- team_status -----------------------------------------------------------------------------------


async def _status(client, db, team_id, label):
    head = await _member_head(db, team_id, label)
    return json.loads(text_of(await mcall(client, head, "team_status")))


async def test_team_status_shows_auto_start_and_room(client, db, hub):
    team = await _team(client, db, layout={**LAYOUT, "models": [O]})
    st = await _status(client, db, team["id"], "Lead")
    assert st["auto_start"] is True
    assert st["room"]["seats_left"] == 8 and st["room"]["sub_leads_left"] == 2 and st["room"]["gpu_left"] == 1
    assert st["room"]["models"] == ["Opus 5.5"]
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    await _running(db, team["id"])
    head = await _member_head(db, team["id"], "L1")
    await _propose_as(client, head, _workers("L1", 1, gpu=(1,)))
    st = await _status(client, db, team["id"], "L1")
    assert st["room"]["seats_left"] == 5 and st["room"]["sub_leads_left"] == 0 and st["room"]["gpu_left"] == 0
    assert st["room"]["group_workers_left"] == {"L1": 2, "L2": 3}


async def test_team_status_without_a_layout(client, db, hub):
    team = await _team(client, db)
    st = await _status(client, db, team["id"], "Lead")
    assert st["auto_start"] is False and st["room"] is None


async def test_team_status_auto_start_off(client, db, hub):
    team = await _team(client, db, layout=LAYOUT, auto_start=False)
    st = await _status(client, db, team["id"], "Lead")
    assert st["auto_start"] is False and st["room"]["auto_start"] is False and st["room"]["sub_leads_left"] == 2


# -- review fixes: run_pending with several proposals, notes once, failures told (M5, M7) -------------


async def _lead_events(db, team_id, label):
    rid = (await db.execute(select(Run.id).where(Run.team_id == uuid.UUID(team_id), Run.team_label == label))).scalar_one()
    texts = [(e.payload or {}).get("text", "") for e in (
        await db.execute(select(RunEvent).where(RunEvent.run_id == rid, RunEvent.kind == "user_message").order_by(RunEvent.id))
    ).scalars()]
    await db.commit()
    return texts


async def _two_groups_pending(client, db, team):
    """L1 and L2 running (pressed by hand), L1 proposing 2 workers and L2 proposing 3, both pending."""
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    r = await client.post(f"/teams/{team['id']}/proposals/{await _pending(db, 'Lead')}/accept", headers=H)
    assert r.status_code == 200, r.text
    await _running(db, team["id"])
    for g, n in (("L1", 2), ("L2", 3)):
        await _propose_as(client, await _member_head(db, team["id"], g), _workers(g, n))


async def test_setup_runs_every_pending_proposal(client, db, hub):
    team = await _team(client, db)
    await _two_groups_pending(client, db, team)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["started"] == ["L1·W1", "L1·W2", "L2·W1", "L2·W2", "L2·W3"]
    assert len(await _labels(db, team["id"])) == 8
    assert any("started at once" in t for t in await _lead_events(db, team["id"], "L2"))


async def test_setup_tells_a_misfit_once(client, db, hub):
    team = await _team(client, db)
    await _two_groups_pending(client, db, team)
    small = {**LAYOUT, "workers_each": 2}
    for _ in range(3):
        r = await client.put(f"/teams/{team['id']}/setup", json={"layout": small, "auto_start": True}, headers=H)
        assert r.status_code == 200, r.text
    assert len(await _labels(db, team["id"])) == 5  # L1's 2 started, L2's 3 do not fit
    notes = [t for t in await _lead_events(db, team["id"], "L2") if "does not fit" in t]
    assert len(notes) == 1
    lines = [t for t in await _lines(db, team["id"]) if t.startswith("L2's proposal waits for you")]
    assert len(lines) == 1
    # a different set-up gives a different reply, told again
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": {**small, "models": [O]}, "auto_start": True}, headers=H)
    assert r.status_code == 200
    assert len([t for t in await _lead_events(db, team["id"], "L2") if "does not fit" in t]) == 2


async def test_setup_tells_the_proposer_a_failed_start(client, db, hub, monkeypatch):
    team = await _team(client, db)
    await _two_groups_pending(client, db, team)
    from api import teams as team_api
    from fastapi import HTTPException

    async def boom(*a, **k):
        raise HTTPException(503, "no host free")

    monkeypatch.setattr(team_api, "_start_member", boom)
    r = await client.put(f"/teams/{team['id']}/setup", json={"layout": LAYOUT, "auto_start": True}, headers=H)
    assert r.status_code == 200 and r.json()["started"] == []
    for g in ("L1", "L2"):
        assert any("could not start your proposal" in t for t in await _lead_events(db, team["id"], g)), g
    assert {s for p, s in await _statuses(db, team["id"]) if p != "Lead"} == {"pending"}


# -- review fixes: a proposal already pressed or replaced (M1, M4) ------------------------------------


async def test_auto_start_after_a_press_says_already_started(client, db, hub):
    from api import team_autostart

    team = await _team(client, db, layout=LAYOUT, auto_start=False)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(2))
    pid = await _pending(db, "Lead")
    assert (await client.post(f"/teams/{team['id']}/proposals/{pid}/accept", headers=H)).status_code == 200
    await db.execute(update(Team).where(Team.id == uuid.UUID(team["id"])).values(layout={**LAYOUT, "auto_start": True}))
    await db.commit()
    out = await team_autostart.after_proposal(db, hub, uuid.UUID(team["id"]), uuid.UUID(pid))
    assert out == {"message": team_autostart.ALREADY}
    assert not any(line.startswith("Auto start:") for line in await _lines(db, team["id"]))
    assert len(await _labels(db, team["id"])) == 3


async def test_auto_start_on_a_replaced_proposal(client, db, hub):
    from api import team_autostart

    team = await _team(client, db, layout=LAYOUT, auto_start=False)
    lead = await _member_head(db, team["id"], "Lead")
    await _propose_as(client, lead, _subs(1))
    old = await _pending(db, "Lead")
    await _propose_as(client, lead, _subs(2))
    await db.execute(update(Team).where(Team.id == uuid.UUID(team["id"])).values(layout={**LAYOUT, "auto_start": True}))
    await db.commit()
    out = await team_autostart.after_proposal(db, hub, uuid.UUID(team["id"]), uuid.UUID(old))
    assert out == {"message": team_autostart.REPLACED}
    assert await _labels(db, team["id"]) == {"Lead": "lead"}


# -- review fix: one start at a time per team (M2, M3) ------------------------------------------------


async def test_team_lock_lets_one_start_at_a_time(db):
    import asyncio

    from fastapi import HTTPException
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from api import teams as team_api

    other = async_sessionmaker(db.bind, expire_on_commit=False)
    a, b = uuid.uuid4(), uuid.uuid4()
    async with other() as s2:
        async with team_api.team_lock(db, a):
            with pytest.raises(HTTPException) as e:  # the same team waits, then gives up
                async with team_api.team_lock(s2, a, wait_s=0.3):
                    pass
            assert e.value.status_code == 503
            async with team_api.team_lock(s2, b, wait_s=0.3):  # another team does not wait
                pass
        order = []

        async def hold(session, name):
            async with team_api.team_lock(session, a, wait_s=5):
                order.append(f"{name} in")
                await asyncio.sleep(0.2)
                order.append(f"{name} out")

        await asyncio.gather(hold(db, "x"), hold(s2, "y"))
        assert order in (["x in", "x out", "y in", "y out"], ["y in", "y out", "x in", "x out"])
        async with team_api.team_lock(s2, a, wait_s=0.3):  # released after use
            pass


# -- I2: start_team turns auto start on only with a layout --------------------------------------------


async def test_start_team_auto_start_only_with_a_layout(client, db, hub):
    await _bigger_host(db)
    _, auth = await _token(db, "a@example.com")
    res = await mcall(client, auth, "start_team", {"name": "A", "layout": LAYOUT})
    out = json.loads(text_of(res))
    assert "Auto start is on" in out["note"]
    assert (await _feed(client, out["team_id"]))["setup"]["auto_start"] is True
    res = await mcall(client, auth, "start_team", {"name": "B"})
    out = json.loads(text_of(res))
    assert "Auto start" not in out["note"]
    assert (await _feed(client, out["team_id"]))["setup"]["auto_start"] is False
    res = await mcall(client, auth, "start_team", {"name": "C", "layout": {**LAYOUT, "auto_start": False}})
    out = json.loads(text_of(res))
    assert "Auto start" not in out["note"]
    assert (await _feed(client, out["team_id"]))["setup"]["auto_start"] is False


async def test_a_team_made_over_mcp_keeps_any_allowed_models(client, db, hub):
    """Review I3: a team made over MCP lists no models, so start_team and the owner's set-up save any model ids. A
    worker that names no model does not fit a set-up that allows only some, and the reason says so, not None."""
    await _bigger_host(db)
    _, auth = await _token(db, "a@example.com")
    lay = {"sub_leads": 0, "workers_each": 0, "lead_workers": 2, "gpu": False}
    res = await mcall(client, auth, "start_team", {"name": "A", "agent": "codex", "layout": {**lay, "models": ["gpt-5-codex"]}})
    assert not res.get("isError"), res
    tid = json.loads(text_of(res))["team_id"]
    assert (await _feed(client, tid))["setup"] == {"auto_start": True, "models": ["gpt-5-codex"]}
    r = await client.put(f"/teams/{tid}/setup", json={"layout": {**lay, "models": ["gpt-5", "codex"]}, "auto_start": True},
                         headers=H)
    assert r.status_code == 200, r.text
    assert (await _feed(client, tid))["setup"]["models"] == ["gpt-5", "codex"]
    await _running(db, tid)
    lead = await _member_head(db, tid, "Lead")
    out = text_of(await _propose_as(client, lead, [{"task": "Part one"}]))
    assert "W1 names no model: the set-up allows only gpt-5, codex" in out
    assert "None" not in out
    assert await _labels(db, tid) == {"Lead": "lead"}
    out = text_of(await _propose_as(client, lead, [{"task": "Part one", "model": "gpt-5"}]))
    assert await _labels(db, tid) == {"Lead": "lead", "W1": "worker"}, out


# -- re-review N1, N2: the lock survives cancels, and waiters are bounded -----------------------------


def _sessions(db):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    return async_sessionmaker(db.bind, expire_on_commit=False)


async def _held(db, team_id) -> int:
    """Advisory locks on the team's key held by any session, from pg_locks (a bigint key is classid:objid)."""
    from sqlalchemy import text

    from api import teams as team_api

    key = team_api.lock_key(team_id) & 0xFFFFFFFFFFFFFFFF
    async with db.bind.connect() as conn:
        n = await conn.scalar(text(
            "select count(*) from pg_locks where locktype = 'advisory' and granted and objsubid = 1 "
            "and classid::bigint = :hi and objid::bigint = :lo"
        ), {"hi": key >> 32, "lo": key & 0xFFFFFFFF})
    return n


async def _free(session, team_id):
    """The lock is free: another session takes it at once."""
    from api import teams as team_api

    async with team_api.team_lock(session, team_id, wait_s=0.5):
        pass


async def test_a_cancelled_holder_frees_the_lock(db):
    import asyncio

    from api import teams as team_api

    a = uuid.uuid4()
    held = asyncio.Event()

    async def hold():
        async with team_api.team_lock(db, a, wait_s=1):
            held.set()
            await asyncio.Event().wait()  # until cancelled

    task = asyncio.create_task(hold())
    await held.wait()
    assert await _held(db, a) == 1
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert await _held(db, a) == 0
    async with _sessions(db)() as s2:
        await _free(s2, a)


async def test_a_cancelled_waiter_leaves_no_lock(db):
    import asyncio

    from api import teams as team_api

    a = uuid.uuid4()
    async with _sessions(db)() as s2, _sessions(db)() as s3:
        async with team_api.team_lock(db, a, wait_s=1):
            waiter = asyncio.create_task(_free_wait(s2, a))
            await asyncio.sleep(0.2)
            waiter.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiter
            assert await _held(db, a) == 1  # only the holder's
        assert await _held(db, a) == 0
        await _free(s3, a)


async def _free_wait(session, team_id):
    from api import teams as team_api

    async with team_api.team_lock(session, team_id, wait_s=5):
        pass


async def test_a_cancel_right_after_the_lock_is_granted_drops_it(db):
    import asyncio
    import types

    from api import teams as team_api

    a = uuid.uuid4()

    class Conn:  # a real connection whose first commit, right after pg_try_advisory_lock, is cancelled
        def __init__(self, real):
            self.real, self.commits = real, 0

        async def scalar(self, *args, **kw):
            return await self.real.scalar(*args, **kw)

        async def commit(self):
            await self.real.commit()
            self.commits += 1
            if self.commits == 1:
                raise asyncio.CancelledError()

        async def invalidate(self):
            await self.real.invalidate()

        async def close(self):
            await self.real.close()

    async def connect():
        return Conn(await db.bind.connect())

    fake = types.SimpleNamespace(bind=types.SimpleNamespace(connect=connect))
    with pytest.raises(asyncio.CancelledError):
        async with team_api.team_lock(fake, a, wait_s=1):
            pytest.fail("the body never runs")
    assert await _held(db, a) == 0
    async with _sessions(db)() as s2:
        await _free(s2, a)


async def test_waiters_are_bounded_per_process(db, monkeypatch):
    import asyncio

    from fastapi import HTTPException

    from api import teams as team_api

    monkeypatch.setattr(team_api, "LOCK_WAITERS", 1)
    monkeypatch.setattr(team_api, "_waiters", __import__("weakref").WeakKeyDictionary())
    a, b = uuid.uuid4(), uuid.uuid4()
    async with _sessions(db)() as s2, _sessions(db)() as s3:
        async with team_api.team_lock(db, a, wait_s=1):
            waiter = asyncio.create_task(_free_wait(s2, a))  # holds the one waiter slot while it polls
            await asyncio.sleep(0.2)
            with pytest.raises(HTTPException) as e:
                async with team_api.team_lock(s3, b, wait_s=0.3):
                    pass
            assert e.value.status_code == 503
        await waiter  # gets the lock once it is free
        await _free(s3, b)


def test_lock_wait_is_30_seconds():
    from api import teams as team_api

    assert team_api.LOCK_WAIT_S == 30
