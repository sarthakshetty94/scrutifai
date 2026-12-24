from typing import Any

SLOTS = ("harness", "hardware", "image", "app_launch")

_REGISTRY: dict[str, dict[str, Any]] = {s: {} for s in SLOTS}


class UnknownOption(KeyError):
    def __init__(self, slot: str, name: str):
        self.slot = slot
        self.name = name
        super().__init__(f"unknown {slot} option: {name}")


def register(slot: str, name: str):
    if slot not in _REGISTRY:
        raise ValueError(f"unknown slot: {slot}")

    def deco(obj: Any) -> Any:
        _REGISTRY[slot][name] = obj
        return obj

    return deco


def get(slot: str, name: str) -> Any:
    try:
        return _REGISTRY[slot][name]
    except KeyError:
        raise UnknownOption(slot, name) from None


def options(slot: str) -> list[str]:
    return list(_REGISTRY[slot])
