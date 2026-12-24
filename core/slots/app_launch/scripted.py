from core.registry import register


@register("app_launch", "scripted")
class ScriptedLaunch:
    """The platform opens the preferred app before the agent starts."""
