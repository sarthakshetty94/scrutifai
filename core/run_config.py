from pydantic import BaseModel, ConfigDict

from core.registry import UnknownOption, get, options


class ConfigError(ValueError):
    def __init__(self, field: str, message: str):
        self.field = field
        self.message = message
        super().__init__(f"{field}: {message}")


class ClientRunConfig(BaseModel):
    """What a client may set: the computer."""

    model_config = ConfigDict(extra="forbid")

    harness: str = "external"
    hardware: str = "cpu"
    image: str = "linux-desktop-v1"
    preferred_app: str | None = None


class RunConfig(ClientRunConfig):
    app_launch: str = "agent"
    locked: bool = False  # the desktop is view-only; the host agent reads it (host_agent/supervisor.py)


def _check(field: str, slot: str, name: str):
    try:
        return get(slot, name)
    except UnknownOption:
        raise ConfigError(field, f"unknown {slot} '{name}'; choose from {options(slot)}") from None


def validate(cfg: RunConfig) -> RunConfig:
    for field in ("harness", "hardware", "image"):
        _check(field, field, getattr(cfg, field))

    # Imported here: importing core.slots.app_launch.apps at module top runs core/slots/__init__.py,
    # which imports the harness, which imports this module.
    from core.slots.app_launch.apps import APPS

    if cfg.preferred_app is not None and cfg.preferred_app not in APPS:
        raise ConfigError("preferred_app", f"unknown app '{cfg.preferred_app}'; choose from {list(APPS)}")
    app_launch = "scripted" if cfg.preferred_app and APPS[cfg.preferred_app].command else "agent"
    _check("app_launch", "app_launch", app_launch)
    return cfg.model_copy(update={"app_launch": app_launch})
