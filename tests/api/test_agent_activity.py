"""Busy, waiting or quiet per run (api/agent_activity.py), for the team page's dots: waiting while a wait_for_message is
open, else busy for 60 s after a tool call, else quiet."""

import uuid

from api import agent_activity as aa


def _rid():
    return uuid.uuid4()


def test_quiet_by_default():
    assert aa.state(_rid()) == "quiet"


def test_busy_after_a_call_then_quiet():
    rid = _rid()
    aa.note_call(rid, now=1000.0)
    assert aa.state(rid, now=1000.5) == "busy"
    assert aa.state(rid, now=1000.0 + aa.BUSY_SECONDS) == "busy"
    assert aa.state(rid, now=1061.0) == "quiet"


def test_waiting_beats_an_old_or_new_call():
    rid = _rid()
    aa.note_call(rid, now=1000.0)
    aa.begin_wait(rid)
    assert aa.state(rid, now=1000.1) == "waiting"
    assert aa.state(rid, now=5000.0) == "waiting"
    aa.end_wait(rid)
    assert aa.state(rid, now=1000.1) == "busy"


def test_two_waits_stay_waiting_until_both_end():
    rid = _rid()
    aa.begin_wait(rid)
    aa.begin_wait(rid)
    aa.end_wait(rid)
    assert aa.state(rid) == "waiting"
    aa.end_wait(rid)
    assert aa.state(rid) == "quiet"
    aa.end_wait(rid)  # one end too many never goes below zero
    aa.begin_wait(rid)
    assert aa.state(rid) == "waiting"
    aa.end_wait(rid)


def test_uuid_and_string_keys_match():
    rid = _rid()
    aa.note_call(str(rid).upper(), now=10.0)
    assert aa.state(rid, now=11.0) == "busy"


def test_thinking_after_a_log_report_then_quiet():
    rid = _rid()
    aa.note_thinking(rid, now=1000.0)
    assert aa.state(rid, now=1000.0 + aa.THINKING_SECONDS) == "thinking"
    assert aa.state(rid, now=1061.0) == "quiet"


def test_order_waiting_busy_thinking_quiet():
    rid = _rid()
    aa.note_thinking(rid, now=1000.0)
    aa.note_call(rid, now=1000.0)
    assert aa.state(rid, now=1001.0) == "busy"  # a tool call in the last 60 s beats thinking
    aa.begin_wait(rid)
    assert aa.state(rid, now=1001.0) == "waiting"
    aa.end_wait(rid)
    aa.note_call(rid, now=900.0)  # the last call is old, the log moved lately
    assert aa.state(rid, now=1001.0) == "thinking"
