import subprocess
import sys

CORE_TABLES = {
    "users", "hosts", "runs", "run_events", "run_files", "jobs", "user_files", "api_tokens",
    "teams", "team_messages", "team_receipts", "team_pins", "team_proposals",
    "oauth_clients", "oauth_codes", "oauth_grants", "oauth_refresh_tokens", "oauth_device_codes",
    "local_requests", "local_install", "local_ended_sessions",
    "github_tokens",  # a team's GitHub token in the open edition (api/github.py)
}


def test_core_models_are_only_core_tables():
    """A fresh process: the core never imports hosted, so the metadata holds only the core tables."""
    code = (
        "import db.models\n"
        "from db.session import Base\n"
        "print(sorted(Base.metadata.tables))\n"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True).stdout
    assert set(eval(out)) == CORE_TABLES
