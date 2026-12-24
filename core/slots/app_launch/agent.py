from core.registry import register


@register("app_launch", "agent")
class AgentLaunch:
    """The agent launches the app itself."""
