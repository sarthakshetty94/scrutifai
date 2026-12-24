from __future__ import annotations

from typing import Any, Optional


class ScrutifAIError(Exception):
    """Any failure of a ScrutifAI API call. `status_code` is None when no response came back."""

    def __init__(self, message: str, status_code: Optional[int] = None, body: Any = None):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.body = body


class AuthenticationError(ScrutifAIError):
    """401: the API key is missing, wrong or revoked."""


class NotFoundError(ScrutifAIError):
    """404: no such computer or team (or not yours)."""


class ConflictError(ScrutifAIError):
    """409: the computer or team is not in a state for this call (still starting, stopped, ...)."""


class RateLimitError(ScrutifAIError):
    """429: too many calls a minute, or too many live computers."""


class ComputerError(ScrutifAIError):
    """502: the computer did not answer or refused the call."""


_BY_STATUS = {401: AuthenticationError, 404: NotFoundError, 409: ConflictError, 429: RateLimitError, 502: ComputerError}


def error_for(status_code: int, body: Any) -> ScrutifAIError:
    detail = body.get("detail") if isinstance(body, dict) else None
    if isinstance(detail, list):  # a validation error: FastAPI's list of problems
        detail = "; ".join(str(d.get("msg", d)) if isinstance(d, dict) else str(d) for d in detail)
    elif isinstance(detail, dict):
        detail = detail.get("message") or str(detail)
    message = str(detail) if detail else f"HTTP {status_code}"
    return _BY_STATUS.get(status_code, ScrutifAIError)(message, status_code, body)
