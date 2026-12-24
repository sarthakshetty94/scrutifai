"""Team auto start fit rules (docs/superpowers/specs/2026-12-21-team-autostart-design.md F1-F6): pure checks of a
proposal against the owner's set-up, no database."""

from api import team_autostart as auto

OPUS = {"id": "claude-opus-5-5", "name": "Opus 5.5", "harness": "claude"}
SONNET = {"id": "claude-sonnet-5-5", "name": "Sonnet 5.5", "harness": "claude"}
MODELS = [OPUS, SONNET]
O, S = OPUS["id"], SONNET["id"]


def lay(subs=2, each=3, own=0, gpu=True, models=None, on=True):
    out = {"sub_leads": subs, "workers_each": each, "lead_workers": own, "gpu": gpu, "auto_start": on}
    if models is not None:
        out["models"] = models
    return out


def m(label, role="worker", task=None, gpu=False):
    return {"label": label, "role": role, "task": task or f"{label} task", "gpu": gpu}


LEAD = m("Lead", "lead", "the whole job")


def sub(n, task=None):
    return {"label": f"L{n}", "role": "lead", "task": task or f"Group {n} brief", "model": O, "gpu": False}


def wk(label, task=None, model=O, gpu=False):
    return {"label": label, "task": task or f"{label} part", "model": model, "gpu": gpu}


def check(layout, members, entries, proposer="Lead", seats=13):
    return auto.check(layout, members, entries, proposer, seats, MODELS)


# -- switch ----------------------------------------------------------------------------------------


def test_on_only_with_the_key_set():
    assert auto.is_on(lay()) is True
    assert auto.is_on(lay(on=False)) is False
    assert auto.is_on({"sub_leads": 2, "workers_each": 3, "lead_workers": 0, "gpu": False}) is False  # made before
    assert auto.is_on(None) is False


def test_shape_and_setup_split():
    full = lay(models=[O])
    assert auto.shape(full) == {"sub_leads": 2, "workers_each": 3, "lead_workers": 0, "gpu": True}
    assert auto.setup(full) == {"auto_start": True, "models": [O]}
    assert auto.setup(None) == {"auto_start": False, "models": None}
    assert auto.shape(None) is None


# -- F1 structure ----------------------------------------------------------------------------------


def test_lead_proposes_the_sub_leads_of_the_layout():
    fit = check(lay(), [LEAD], [sub(1), sub(2)])
    assert fit.ok and fit.why == ""


def test_partial_proposals_fit():
    assert check(lay(), [LEAD], [sub(1)]).ok
    assert check(lay(), [LEAD, m("L1", "sublead")], [sub(2)]).ok


def test_too_many_sub_leads():
    fit = check(lay(), [LEAD], [sub(1), sub(2), sub(3)])
    assert not fit.ok
    assert "2 sub-Leads" in fit.why and "at most 2" in fit.why
    assert "Propose again" in fit.why


def test_lead_workers_limited_to_lead_workers():
    fit = check(lay(own=0), [LEAD], [wk("W1")])
    assert not fit.ok and "no workers of its own" in fit.why
    assert check(lay(subs=0, each=0, own=2), [LEAD], [wk("W1"), wk("W2")]).ok
    assert not check(lay(subs=0, each=0, own=2), [LEAD], [wk("W1"), wk("W2"), wk("W3")]).ok


def test_sub_lead_group_limit():
    members = [LEAD, m("L1", "sublead"), m("L2", "sublead")]
    assert check(lay(), members, [wk("L1·W1"), wk("L1·W2"), wk("L1·W3")], "L1").ok
    fit = check(lay(each=2), members, [wk("L1·W1"), wk("L1·W2"), wk("L1·W3")], "L1")
    assert not fit.ok and "L1" in fit.why and "at most 2" in fit.why


def test_other_groups_do_not_count_against_mine():
    members = [LEAD, m("L1", "sublead"), m("L2", "sublead"), m("L1·W1"), m("L1·W2"), m("L1·W3")]
    assert check(lay(), members, [wk("L2·W1"), wk("L2·W2"), wk("L2·W3")], "L2").ok


# -- F5 full ---------------------------------------------------------------------------------------


def test_a_full_group_says_nothing_more_to_propose():
    members = [LEAD, m("L1", "sublead"), m("L1·W1"), m("L1·W2"), m("L1·W3")]
    fit = check(lay(), members, [wk("L1·W4")], "L1")
    assert not fit.ok and fit.full
    assert "full" in fit.why and "Nothing more to propose" in fit.why and "Propose again" not in fit.why


def test_stopped_members_still_count():  # a stopped computer keeps its seat, so it keeps its place in the layout
    members = [LEAD, m("L1", "sublead"), m("L1·W1"), m("L1·W2"), m("L1·W3")]  # statuses are not looked at
    assert not check(lay(), members, [wk("L1·W4")], "L1").ok


# -- F2 count --------------------------------------------------------------------------------------


def test_seats_cap_below_the_layout():
    fit = check(lay(), [LEAD], [sub(1), sub(2)], seats=2)
    assert not fit.ok and "1 free seat" in fit.why


def test_no_seat_at_all():
    fit = check(lay(subs=0, each=0, own=3), [LEAD, m("W1")], [wk("W2")], seats=2)
    assert not fit.ok and fit.full


# -- F3 models -------------------------------------------------------------------------------------


def test_models_list_enforced():
    fit = check(lay(models=[O]), [LEAD], [sub(1), {**sub(2), "model": S}])
    assert not fit.ok and "L2" in fit.why and "Sonnet 5.5" in fit.why and "Opus 5.5" in fit.why


def test_no_models_list_means_any_connected():
    assert check(lay(), [LEAD], [sub(1), {**sub(2), "model": S}]).ok


# -- F4 duplicates ---------------------------------------------------------------------------------


def test_same_task_as_a_member_is_a_duplicate():
    members = [LEAD, m("L1", "sublead", "Group 1 brief")]
    fit = check(lay(), members, [sub(2, task="  group 1   BRIEF ")])
    assert not fit.ok and "L1" in fit.why and "already" in fit.why


def test_same_task_twice_in_one_proposal():
    fit = check(lay(), [LEAD], [sub(1, "same"), sub(2, "Same")])
    assert not fit.ok and "same task" in fit.why


# -- F6 GPU ----------------------------------------------------------------------------------------


def test_gpu_given_once_per_team():
    members = [LEAD, m("L1", "sublead")]
    fit = check(lay(), members, [wk("L1·W1", gpu=True), wk("L1·W2", gpu=True), wk("L1·W3")], "L1")
    assert fit.ok
    assert fit.gpu == {"L1·W1": True, "L1·W2": False, "L1·W3": False}
    assert fit.no_gpu == ["L1·W2"]


def test_gpu_already_used():
    members = [LEAD, m("L1", "sublead"), m("L2", "sublead"), m("L1·W1", gpu=True)]
    fit = check(lay(), members, [wk("L2·W1", gpu=True)], "L2")
    assert fit.ok and fit.gpu == {"L2·W1": False} and fit.no_gpu == ["L2·W1"]


def test_no_gpu_in_the_layout():
    fit = check(lay(gpu=False), [LEAD, m("L1", "sublead")], [wk("L1·W1", gpu=True)], "L1")
    assert fit.ok and fit.gpu == {"L1·W1": False} and fit.no_gpu == ["L1·W1"]


# -- the reply -------------------------------------------------------------------------------------


def test_reply_says_what_fits():
    fit = check(lay(models=[O]), [LEAD], [sub(1), sub(2), sub(3)])
    assert "2 sub-Leads with 3 workers each, one worker with a GPU (9 computers)" in fit.why
    assert "models: Opus 5.5" in fit.why


# -- the room left, for team_status --------------------------------------------------------------------


def test_room_counts_what_is_left():
    members = [LEAD, m("L1", "sublead"), m("L1·W1", gpu=True)]
    r = auto.room(lay(models=[O]), members, 13, MODELS)
    assert r == {
        "auto_start": True,
        "layout": "2 sub-Leads with 3 workers each, one worker with a GPU (9 computers)",
        "seats_left": 6,
        "sub_leads_left": 1,
        "lead_workers_left": 0,
        "group_workers_left": {"L1": 2},
        "gpu_left": 0,
        "models": ["Opus 5.5"],
    }


def test_room_with_seats_below_the_layout_and_any_model():
    r = auto.room(lay(gpu=False), [LEAD], 4, MODELS)
    assert r["seats_left"] == 3 and r["gpu_left"] == 0 and r["models"] == "any connected model"
    assert r["group_workers_left"] == {}


def test_room_without_a_layout():
    assert auto.room(None, [LEAD], 13, MODELS) is None


def test_member_instructions_describe_auto_start():
    import uuid

    from api.routes.mcp import Member, team_instructions

    for role, label in (("lead", "Lead"), ("sublead", "L1")):
        text = team_instructions(Member(uuid.uuid4(), uuid.uuid4(), label, role))
        assert "auto start" in text and "automatic reply" in text and "Start workers" in text, role


# -- I1: the wrong kind of entry is told what does fit ----------------------------------------------


def test_lead_proposes_a_worker_in_a_sub_lead_layout():
    fit = check(lay(), [LEAD], [wk("W1")])
    assert not fit.ok and not fit.full
    assert "Propose sub-Leads (2 left) instead of workers" in fit.why
    assert "Nothing more" not in fit.why and "Propose again" in fit.why


def test_lead_proposes_a_sub_lead_in_a_flat_layout():
    fit = check(lay(subs=0, each=0, own=3), [LEAD], [sub(1)])
    assert not fit.ok and not fit.full
    assert "Propose workers of your own (3 left) instead of sub-Leads" in fit.why


def test_lead_proposes_a_sub_lead_and_a_worker_in_2x3():
    fit = check(lay(), [LEAD], [sub(1), wk("W1")])
    assert not fit.ok and not fit.full
    assert "Propose sub-Leads (2 left) instead of workers" in fit.why


def test_lead_full_only_when_no_room_of_any_kind():
    members = [LEAD, m("L1", "sublead"), m("L2", "sublead")]
    fit = check(lay(), members, [wk("W1")])
    assert fit.full and "Nothing more to propose for the Lead" in fit.why
    fit = check(lay(own=1), members, [wk("W1"), wk("W2")])
    assert not fit.full and "What fits now: up to 1 worker of your own" in fit.why


def test_sub_lead_told_its_group_room():
    members = [LEAD, m("L1", "sublead"), m("L1·W1")]
    fit = check(lay(each=2), members, [wk("L1·W2"), wk("L1·W3")], "L1")
    assert not fit.full and "What fits now: up to 1 worker in your group" in fit.why
