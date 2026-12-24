"""Text summary of a user takeover, handed to the agent when control returns.

Events come from the input logger and the note from the user. Malformed events
are skipped, and all text is collapsed to one line so a crafted window title or
typed text cannot forge summary lines.
"""

import re

MAX_LINES = 100
MAX_TEXT = 200
MAX_WINDOW = 100
FINAL_LINE = "Take a screenshot to see the current state, then continue the task."
PRIVATE_LINE = "- paused the recording and entered a password. What they did after that was not recorded."

_CONTROL_OR_SPACE = re.compile(r"[\x00-\x1f\x7f\s]+")


def _clean(value) -> str:
    return _CONTROL_OR_SPACE.sub(" ", str(value)).strip()


def _field(event: dict, name: str) -> str | None:
    value = event.get(name)
    return None if value is None else _clean(value)


def _event_line(event) -> str | None:
    """Return the summary line for one event, or None if it cannot be rendered."""
    if not isinstance(event, dict):
        return None
    window = (_field(event, "window") or "")[:MAX_WINDOW]
    kind = event.get("type")
    if kind == "click":
        x, y = _field(event, "x"), _field(event, "y")
        if x is None or y is None:
            return None
        return f'- clicked ({x}, {y}) in "{window}"'
    if kind == "key":
        key = _field(event, "key")
        if key is None:
            return None
        return f'- pressed {key} in "{window}"'
    if kind == "text":
        text = _field(event, "text")
        if text is None:
            return None
        return f'- typed "{text[:MAX_TEXT]}" in "{window}"'
    return None


def summarize(events: list, note: str | None, started: float, ended: float, private: bool = False) -> str:
    """`private`: the user paused the recording to type a password, and nothing from then on was logged."""
    seconds = round(ended - started)
    lines = [f"The user took control for {seconds} seconds and did the following:"]
    rendered = [line for line in (_event_line(e) for e in events) if line is not None]
    if rendered or private:
        lines.extend(rendered[:MAX_LINES])
        extra = len(rendered) - MAX_LINES
        if extra > 0:
            lines.append(f"- … and {extra} more actions")
        if private:
            lines.append(PRIVATE_LINE)
    else:
        lines.append("The user took control and made no changes.")
    cleaned_note = _clean(note) if note else ""
    if cleaned_note:
        lines.append(f"The user's note: {cleaned_note}")
    lines.append(FINAL_LINE)
    return "\n".join(lines)
