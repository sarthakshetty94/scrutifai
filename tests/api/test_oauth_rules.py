"""api/oauth.py rules that need no database: redirect URIs, PKCE, user codes, resources."""

import base64
import hashlib

import pytest

from api import oauth
from core.settings import settings


@pytest.fixture(autouse=True)
def _web(monkeypatch):
    monkeypatch.setattr(settings, "web_url", "https://app.example.com/")


@pytest.mark.parametrize(
    "uri",
    [
        "http://localhost:51234/callback",
        "http://127.0.0.1:8080/callback",
        "http://[::1]:9000/cb",
        "http://localhost/callback",
        "https://claude.ai/api/mcp/auth_callback",
        "https://chatgpt.com/connector_platform_oauth_redirect",
        "https://vscode.dev/redirect",
        "cursor://anysphere.cursor-mcp/oauth/callback",
        "com.example.app:/oauth2redirect",
    ],
)
def test_registrable_redirects(uri):
    assert oauth.redirect_ok(uri), uri


@pytest.mark.parametrize(
    "uri",
    [
        "http://example.com/callback",  # plain http off this computer
        "http://localhost.evil.com/cb",
        "https://app.example.com/cb#frag",  # fragments are not allowed (RFC 6749 3.1.2)
        "javascript:alert(1)",
        "data:text/html,hi",
        "file:///etc/passwd",
        "vbscript:x",
        "https:///nohost",
        "not a uri",
        "",
        "https://user:pass@example.com/cb",
        "https://example.com/" + "a" * 2100,
    ],
)
def test_refused_redirects(uri):
    assert not oauth.redirect_ok(uri), uri


def test_redirect_match_is_exact_except_the_loopback_port():
    reg = ["http://localhost:5000/callback", "https://claude.ai/api/mcp/auth_callback"]
    assert oauth.redirect_matches(reg, "http://localhost:5000/callback")
    assert oauth.redirect_matches(reg, "http://localhost:61000/callback")  # RFC 8252 7.3: any port on loopback
    assert oauth.redirect_matches(reg, "https://claude.ai/api/mcp/auth_callback")
    assert not oauth.redirect_matches(reg, "http://127.0.0.1:5000/callback")  # another host
    assert not oauth.redirect_matches(reg, "http://localhost:5000/callback/x")
    assert not oauth.redirect_matches(reg, "http://localhost:5000/callback?x=1")
    assert not oauth.redirect_matches(reg, "https://claude.ai/api/mcp/auth_callback/")
    assert not oauth.redirect_matches(reg, "https://claude.ai:444/api/mcp/auth_callback")
    assert not oauth.redirect_matches(reg, "https://CLAUDE.ai/api/mcp/auth_callback")


def _s256(verifier: str) -> str:
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def test_pkce_s256():
    v = "a" * 43
    assert oauth.pkce_ok(v, _s256(v))
    assert not oauth.pkce_ok("b" * 43, _s256(v))
    assert not oauth.pkce_ok("short", _s256("short"))  # 43..128 characters
    assert not oauth.pkce_ok("a" * 129, _s256("a" * 129))
    assert not oauth.pkce_ok("a" * 42 + "!", _s256("a" * 42 + "!"))  # unreserved characters only
    assert not oauth.pkce_ok(v, v)  # "plain" is never accepted


def test_challenge_shape():
    assert oauth.challenge_ok(_s256("x" * 50))
    assert not oauth.challenge_ok("")
    assert not oauth.challenge_ok("abc")
    assert not oauth.challenge_ok("=" * 43)


def test_user_codes():
    code = oauth.new_user_code()
    assert len(code) == 9 and code[4] == "-"
    assert all(c in oauth.USER_CODE_ALPHABET for c in code.replace("-", ""))
    assert oauth.normal_user_code(code.lower().replace("-", " ")) == code
    assert oauth.normal_user_code("bcdf-ghjk") == "BCDF-GHJK"
    assert oauth.normal_user_code("BCDFGHJ") is None
    assert oauth.normal_user_code("BCDF-GHJA") is None  # A is not in the alphabet


def test_issuer_and_resource():
    assert oauth.issuer() == "https://app.example.com"
    assert oauth.resource_url() == "https://app.example.com/mcp"
    assert oauth.resource_ok("")
    assert oauth.resource_ok("https://app.example.com/mcp")
    assert oauth.resource_ok("https://app.example.com/mcp/")
    assert oauth.resource_ok("https://app.example.com")
    assert not oauth.resource_ok("https://evil.example.com/mcp")
    assert not oauth.resource_ok("https://app.example.com/other")
