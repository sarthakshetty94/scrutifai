"""ScrutifAI: computers for your AI agents. See README.md for a quickstart."""

from ._async_client import AsyncComputer, AsyncScrutifAI, AsyncTeam
from ._client import Computer, ScrutifAI, Team
from ._errors import (
    AuthenticationError,
    ComputerError,
    ConflictError,
    NotFoundError,
    RateLimitError,
    ScrutifAIError,
)
from ._models import ActionResult, CommandResult, ComputerInfo, Image, Output, Outputs, TeamSummary, UploadResult

__version__ = "0.1.0"

__all__ = [
    "ActionResult", "AsyncComputer", "AsyncScrutifAI", "AsyncTeam", "AuthenticationError", "CommandResult", "Computer",
    "ComputerError", "ComputerInfo", "ConflictError", "Image", "NotFoundError", "Output", "Outputs", "RateLimitError",
    "ScrutifAI", "ScrutifAIError", "Team", "TeamSummary", "UploadResult",
]
