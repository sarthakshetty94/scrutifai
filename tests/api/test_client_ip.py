from starlette.requests import Request

from api.client_ip import client_ip
from core.settings import settings


def _request(headers: dict[str, str], peer: str) -> Request:
    scope = {
        "type": "http",
        "headers": [(k.lower().encode(), v.encode()) for k, v in headers.items()],
        "client": (peer, 1234),
    }
    return Request(scope)


def test_client_ip_uses_the_configured_header(monkeypatch):
    monkeypatch.setattr(settings, "journey_ip_header", "X-Forwarded-For")
    assert client_ip(_request(headers={"x-forwarded-for": "203.0.113.7, 10.0.0.1"}, peer="10.0.0.2")) == "203.0.113.7"


def test_client_ip_without_a_header_is_the_peer(monkeypatch):
    monkeypatch.setattr(settings, "journey_ip_header", "")
    assert client_ip(_request(headers={}, peer="198.51.100.4")) == "198.51.100.4"


def test_client_ip_ignores_the_header_when_none_is_configured(monkeypatch):
    monkeypatch.setattr(settings, "journey_ip_header", "")
    assert client_ip(_request(headers={"x-forwarded-for": "1.1.1.1, 2.2.2.2"}, peer="9.9.9.9")) == "9.9.9.9"


def test_client_ip_falls_back_to_the_peer_when_the_header_is_absent(monkeypatch):
    monkeypatch.setattr(settings, "journey_ip_header", "X-Forwarded-For")
    assert client_ip(_request(headers={}, peer="9.9.9.9")) == "9.9.9.9"
