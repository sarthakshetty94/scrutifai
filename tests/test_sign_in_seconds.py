"""The life of a sign-in code is one number in three places: the server, the command-line tool and the one-line
maker in docs/install.md. The server refuses a code made before it started, and works that time out as `exp` minus
its own number, so a maker that adds less would have its first link after every start refused."""

import re
from pathlib import Path

from api import local_auth

ROOT = Path(__file__).resolve().parents[1]


def test_the_cli_adds_the_same_seconds_as_the_server():
    text = (ROOT / "cli" / "src" / "local.ts").read_text(encoding="utf-8")
    found = re.search(r"^const CODE_SECONDS = (\d+);", text, re.M)
    assert found, "cli/src/local.ts no longer has CODE_SECONDS"
    assert int(found.group(1)) == local_auth.SIGN_IN_SECONDS


def test_the_one_line_maker_in_the_install_doc_adds_the_same_seconds():
    text = (ROOT / "docs" / "install.md").read_text(encoding="utf-8")
    found = re.search(r"Math\.floor\(Date\.now\(\)/1000\)\+(\d+)", text)
    assert found, "docs/install.md no longer has the one-line maker"
    assert int(found.group(1)) == local_auth.SIGN_IN_SECONDS
