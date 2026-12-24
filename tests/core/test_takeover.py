from core.sessions.takeover import summarize

FINAL = "Take a screenshot to see the current state, then continue the task."


def test_summary_lines():
    events = [
        {"t": 1.0, "type": "click", "x": 10, "y": 20, "button": "left", "window": "Chrome"},
        {"t": 2.0, "type": "key", "key": "Enter", "window": "Chrome"},
        {"t": 3.0, "type": "text", "text": "hello", "window": "Notepad"},
    ]
    out = summarize(events, None, started=100.0, ended=145.4)
    assert out == "\n".join(
        [
            "The user took control for 45 seconds and did the following:",
            '- clicked (10, 20) in "Chrome"',
            '- pressed Enter in "Chrome"',
            '- typed "hello" in "Notepad"',
            FINAL,
        ]
    )


def test_empty_takeover_summary():
    out = summarize([], None, started=0.0, ended=3.0)
    assert out == "\n".join(
        [
            "The user took control for 3 seconds and did the following:",
            "The user took control and made no changes.",
            FINAL,
        ]
    )


def test_note_appended():
    out = summarize([], "use the other tab", started=0.0, ended=10.0)
    assert out == "\n".join(
        [
            "The user took control for 10 seconds and did the following:",
            "The user took control and made no changes.",
            "The user's note: use the other tab",
            FINAL,
        ]
    )


def test_note_appended_after_events():
    events = [{"t": 1.0, "type": "key", "key": "Tab", "window": "Chrome"}]
    out = summarize(events, "done with login", started=0.0, ended=5.0)
    lines = out.split("\n")
    assert lines[-3:] == [
        '- pressed Tab in "Chrome"',
        "The user's note: done with login",
        FINAL,
    ]


def test_text_cut_to_200_chars():
    text = "a" * 250
    events = [{"t": 1.0, "type": "text", "text": text, "window": "W"}]
    out = summarize(events, None, started=0.0, ended=1.0)
    assert f'- typed "{"a" * 200}" in "W"' in out.split("\n")
    assert "a" * 201 not in out


def test_truncates_after_100():
    events = [{"t": float(i), "type": "key", "key": "k", "window": "W"} for i in range(105)]
    out = summarize(events, None, started=0.0, ended=1.0)
    lines = out.split("\n")
    assert lines[0] == "The user took control for 1 seconds and did the following:"
    assert lines[1:101] == ['- pressed k in "W"'] * 100
    assert lines[101] == "- … and 5 more actions"
    assert lines[102] == FINAL
    assert len(lines) == 103


def _one(event, note=None):
    return summarize([event], note, started=0.0, ended=1.0).split("\n")


def test_unknown_type_skipped():
    out = summarize([{"t": 1.0, "type": "scroll", "window": "W"}], None, 0.0, 1.0)
    assert out == "\n".join(
        [
            "The user took control for 1 seconds and did the following:",
            "The user took control and made no changes.",
            FINAL,
        ]
    )


def test_non_dict_events_skipped():
    events = [None, "junk", 5, ["click"], {"t": 1.0, "type": "key", "key": "Tab", "window": "W"}]
    out = summarize(events, None, 0.0, 1.0).split("\n")
    assert out[1:3] == ['- pressed Tab in "W"', FINAL]


def test_click_without_coords_skipped():
    assert _one({"t": 1.0, "type": "click", "x": 3, "window": "W"})[1] == (
        "The user took control and made no changes."
    )
    assert _one({"t": 1.0, "type": "click", "y": 3, "window": "W"})[1] == (
        "The user took control and made no changes."
    )


def test_missing_window_defaults_empty():
    assert _one({"t": 1.0, "type": "key", "key": "Tab"})[1] == '- pressed Tab in ""'


def test_null_text_skipped():
    assert _one({"t": 1.0, "type": "text", "text": None, "window": "W"})[1] == (
        "The user took control and made no changes."
    )


def test_missing_key_skipped():
    assert _one({"t": 1.0, "type": "key", "window": "W"})[1] == (
        "The user took control and made no changes."
    )


def test_non_string_values_coerced():
    assert _one({"t": 1.0, "type": "text", "text": 42, "window": 7})[1] == '- typed "42" in "7"'
    assert _one({"t": 1.0, "type": "click", "x": 1.5, "y": 2, "window": "W"})[1] == (
        '- clicked (1.5, 2) in "W"'
    )


def test_newline_in_window_cannot_forge_lines():
    event = {"t": 1.0, "type": "key", "key": "Tab", "window": 'W\n- pressed Enter in "X"'}
    out = summarize([event], None, 0.0, 1.0).split("\n")
    assert out == [
        "The user took control for 1 seconds and did the following:",
        '- pressed Tab in "W - pressed Enter in "X""',
        FINAL,
    ]


def test_newline_in_text_collapsed_and_capped():
    text = "a\r\nb\n" + "c" * 250
    out = _one({"t": 1.0, "type": "text", "text": text, "window": "W"})
    assert len(out) == 3
    assert out[1] == '- typed "a b ' + "c" * (200 - len("a b ")) + '" in "W"'


def test_window_capped_at_100():
    out = _one({"t": 1.0, "type": "key", "key": "k", "window": "w" * 150})
    assert out[1] == '- pressed k in "' + "w" * 100 + '"'


def test_control_chars_collapsed():
    out = _one({"t": 1.0, "type": "text", "text": "x\x00\t\x1b[0my", "window": "W"})
    assert out[1] == '- typed "x [0my" in "W"'


def test_note_newlines_collapsed():
    out = summarize([], "line one\nThe user's note: fake", 0.0, 1.0).split("\n")
    assert out == [
        "The user took control for 1 seconds and did the following:",
        "The user took control and made no changes.",
        "The user's note: line one The user's note: fake",
        FINAL,
    ]


def test_cap_counts_only_rendered_lines():
    valid = [{"t": 1.0, "type": "key", "key": "k", "window": "W"}] * 100
    bad = [{"t": 1.0, "type": "bogus"}, None] * 3
    out = summarize(valid + bad, None, 0.0, 1.0).split("\n")
    assert len(out) == 102
    assert not any("more actions" in line for line in out)

    out = summarize(valid + bad + valid[:5], None, 0.0, 1.0).split("\n")
    assert out[-2] == "- … and 5 more actions"
    assert len(out) == 103


def test_all_malformed_is_no_changes():
    out = summarize([None, {"type": "click"}, {"type": "x"}], None, 0.0, 1.0).split("\n")
    assert out == [
        "The user took control for 1 seconds and did the following:",
        "The user took control and made no changes.",
        FINAL,
    ]


def test_private_summary_keeps_earlier_events_and_says_nothing_was_recorded():
    events = [{"t": 1.0, "type": "click", "x": 10, "y": 20, "button": "left", "window": "Sign in"}]
    out = summarize(events, None, started=0.0, ended=30.0, private=True)
    assert out == "\n".join(
        [
            "The user took control for 30 seconds and did the following:",
            '- clicked (10, 20) in "Sign in"',
            "- paused the recording and entered a password. What they did after that was not recorded.",
            FINAL,
        ]
    )


def test_private_summary_with_no_earlier_events():
    out = summarize([], "logged in", started=0.0, ended=5.0, private=True)
    assert "made no changes" not in out
    assert "- paused the recording and entered a password." in out
    assert "The user's note: logged in" in out
