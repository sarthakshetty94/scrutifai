"""GitHub repositories plugged into a team's computers (the open edition: `available`).

The owner saves one GitHub access token on the Account page (api/routes/github.py). A team names up to REPOS_MAX
repositories as `owner/name` when it starts (`POST /teams`, the `start_team` tool) or right after (`plug`, the app's
start form). When a computer of such a team becomes ready (api/hosts.py: the host's `running`, so the Lead, each worker
and a computer brought back by Start again), `set_up` gives it the token, sets git up and copies each repository into
/home/agent/repos/<name>. It runs in a task of its own and the copying runs in the background on the computer, so the
computer is usable at once.

The token. It is kept in `github_tokens`, encrypted (`seal`) with a key made from the install's own secret, so a copy
of the database alone does not give it. It leaves this module in two ways only: to api.github.com in an
`Authorization` header when it is saved (`whoami`), and to a computer as the standard input of one command
(`RunExec.stdin`, core/hostproto.py), which writes it to a git credential store file of its own (CRED_FILE, mode 600)
that git is told to use for https://github.com only. It is never in a command line, a clone address, `.git/config`,
an environment variable, an event, a system line, a log line or an answer of the API. Every line this module writes
for people passes `scrub` first.

Nothing here records a `tool` event or moves a computer's idle timer: these are the server's own commands, not an
agent's (as api.teams._shell).
"""

import asyncio
import base64
import binascii
import logging
import re
import shlex
import uuid
from datetime import datetime, timezone

import httpx
from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from api import local_auth
from api.events import record_event
from api.hosts import HostError
from core.extensions import ext
from core.hostproto import RunExec
from core.sessions.lifecycle import Status
from core.settings import settings
from db.models import GitHubToken, Host, Run, Team, User

log = logging.getLogger("api.github")

REPOS_MAX = 5  # repositories a team may name
HOME = "/home/agent"
REPOS_DIR = f"{HOME}/repos"
OWN_DIR = f"{HOME}/.scrutifai"  # this module's own folder in a computer's home
CRED_FILE = f"{OWN_DIR}/github-credentials"  # the git credential store file: the token, for github.com only
PARTIAL_DIR = f"{OWN_DIR}/cloning"  # a repository while it is being copied: moved to REPOS_DIR when it is whole
HELPER_KEY = "credential.https://github.com.helper"  # git asks this helper for github.com only
API_USER = "https://api.github.com/user"
ASK_S = 10.0  # the wait for GitHub's answer when a token is saved
TOKEN_MAX = 255

NOT_HERE = "GitHub repositories are not available here"
NAME_HELP = "write it as owner/name, for example octocat/hello-world"
NOT_A_TOKEN = (
    "That is not a GitHub token. Copy the whole token from GitHub: it has only letters, numbers and _ in it."
)
BAD_BODY = 'Send the GitHub token as {"token": "..."} and nothing else.'
SAID_NO = (
    "GitHub did not accept this token. Check that you copied all of it and that it has not run out. Nothing was saved."
)
AWAY = "GitHub could not be reached. Nothing was saved. Try again in a minute."
NO_SECRET = (
    "This install has no secret of its own, so it cannot keep a token safely. Set SCRUTIFAI_LOCAL_TOKEN and start "
    "ScrutifAI again."
)
UNREADABLE = "The saved token can no longer be read, because this install's secret changed. Paste it again."

# GitHub's own rules. An account name: letters, numbers and single hyphens, not at an end, at most 39. A repository
# name: letters, numbers, dot, hyphen and underscore, at most 100, not only dots, not ending in .git.
_OWNER = re.compile(r"[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}")
_NAME = re.compile(r"[A-Za-z0-9._-]{1,100}")
_ADDRESS = re.compile(r"(?:https://)?(?:www\.)?github\.com/", re.IGNORECASE)  # a full address typed by a person
_LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,38}")  # as GitHub says who a token belongs to (a managed user has a _)
_TOKEN = re.compile(r"[A-Za-z0-9_]{1,%d}" % TOKEN_MAX)
_TOKEN_SHAPES = re.compile(r"(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})")
_USERINFO = re.compile(r"(://)[^/\s@]+@")


def available() -> bool:
    """The open edition only: with the hosted add-on loaded the routes are a 404, a team takes no repositories and
    no computer is set up."""
    return ext.loaded is None


# -- repository names ---------------------------------------------------------------------------------


def clean_repo(raw) -> str:
    """One repository as it is kept: `owner/name`. A full https://github.com/owner/name address (with or without
    .git or a last slash) is taken as that. 422 in plain words for anything else: both names are checked against
    GitHub's own characters, so no other site, no path, no option and no shell sign gets through."""
    if not isinstance(raw, str):
        raise HTTPException(422, f"a repository is text: {NAME_HELP}")
    text = raw.strip()
    if m := _ADDRESS.match(text):
        text = text[m.end():]
        text = text[:-1] if text.endswith("/") else text
    text = text[:-4] if text.endswith(".git") else text
    owner, slash, name = text.partition("/")
    if (not slash or not _OWNER.fullmatch(owner) or len(owner) > 39 or not _NAME.fullmatch(name) or set(name) == {"."}
            or name.lower().endswith(".git")):
        raise HTTPException(422, f"{raw.strip()[:60]!r} is not a GitHub repository: {NAME_HELP}")
    return f"{owner}/{name}"


def clean_repos(raw) -> list[str]:
    """A team's repositories as they are kept: at most REPOS_MAX of `clean_repo`, each once (GitHub reads names
    without case). None is none. Two with the same name are refused: they would share one folder. 422 otherwise."""
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise HTTPException(422, f"repositories must be a list of names: for each one, {NAME_HELP}")
    out: list[str] = []
    for item in raw:
        repo = clean_repo(item)
        if repo.lower() not in [r.lower() for r in out]:
            out.append(repo)
    if len(out) > REPOS_MAX:
        raise HTTPException(422, f"a team can have at most {REPOS_MAX} repositories")
    names: dict[str, str] = {}
    for repo in out:
        name = repo.split("/")[1].lower()
        if name in names:
            raise HTTPException(
                422, f"{names[name]} and {repo} have the same name: their folders on a computer would be the same. "
                "Leave one of them out."
            )
        names[name] = repo
    return out


def team_repos(raw) -> list[str]:
    """`clean_repos` for a team that is being made. 422 when it names any where they are not available."""
    repos = clean_repos(raw)
    if repos and not available():
        raise HTTPException(422, NOT_HERE)
    return repos


def repos_of(team: Team | None) -> list[str]:
    """The team's repositories. None where they are not available."""
    return list(team.repos or []) if team is not None and available() else []


def folder(repo: str) -> str:
    """Where a repository is on each computer of its team."""
    return f"{REPOS_DIR}/{repo.split('/')[1]}"


def described(repos: list[str]) -> list[dict]:
    return [{"repo": r, "folder": folder(r)} for r in repos]


# -- what the agents are told (G5) ----------------------------------------------------------------------


def branch_prefix(label: str) -> str:
    """The start of a member's own branch names: "scrutifai/w1/", "scrutifai/l1-w2/"."""
    return "scrutifai/" + re.sub(r"[^a-z0-9]+", "-", str(label).lower()).strip("-") + "/"


def rules_text(repos: list[str], label: str, role: str) -> str:
    """The team's repositories, their folders and the rules for working in them, for a member's instructions.
    Empty for a team with none."""
    if not repos:
        return ""
    prefix = branch_prefix(label)
    where = " and ".join(f"{r} in {folder(r)}" for r in repos)
    if role == "lead":
        tell = "At the end, tell the owner the branch names: yours and every member's."
    elif role == "sublead":
        tell = "Tell the Lead the branch name when you have pushed, and pass on your workers' branch names."
    else:
        tell = "Tell the Lead the branch name when you have pushed."
    what = "GitHub repositories" if len(repos) > 1 else "a GitHub repository"
    return (
        f"This team works on {what}, copied onto every computer of the team: {where}. A big one may still be "
        "copying when you start: if its folder is not there after a few minutes, team_status with channel #team "
        "shows why, and you can copy it yourself with git clone "
        "https://github.com/<owner>/<name>. In a repository, work on a branch of your own whose name starts with "
        f"{prefix} (then a few words for the work, such as {prefix}fix-sign-in), commit there and push that branch "
        "(git push -u origin <branch>). Never push to the default branch and never force-push, unless the owner says "
        f"so. If GitHub refuses a push, tell the owner: their GitHub token decides what the team may push. {tell} "
    )


# -- the token: its shape, its encryption, whose it is ----------------------------------------------------


def clean_token(raw) -> str:
    """A pasted token without the spaces around it. 422 unless it has GitHub's token characters only: that also keeps
    a line break or a sign with a meaning for git or a shell out of the credential file."""
    token = raw.strip() if isinstance(raw, str) else ""
    if not _TOKEN.fullmatch(token):
        raise HTTPException(422, NOT_A_TOKEN)
    return token


def _key() -> bytes | None:
    """The Fernet key the tokens are encrypted with: made (HKDF-SHA256, with this use's own label) from the install's
    secret, never the secret itself. The secret is SCRUTIFAI_LOCAL_TOKEN (api/local_auth.py: 32 characters or more,
    made at install), or the file-link secret on an install that has no local token (the prototype). None with
    neither. A changed secret gives another key: the saved token then opens no more and is pasted again."""
    secret = local_auth.local_token() or (settings.file_link_secret or "").strip()
    if not secret:
        return None
    raw = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=b"scrutifai github token v1").derive(secret.encode())
    return base64.urlsafe_b64encode(raw)


def seal(token: str) -> str:
    """The token as the database keeps it: encrypted and signed (Fernet: AES-128-CBC with HMAC-SHA256)."""
    key = _key()
    if key is None:
        raise HTTPException(503, NO_SECRET)
    return Fernet(key).encrypt(token.encode()).decode()


def unseal(sealed: str) -> str | None:
    """The token of a stored text, or None when this install's key does not open it."""
    key = _key()
    if key is None or not sealed:
        return None
    try:
        return Fernet(key).decrypt(sealed.encode()).decode()
    except (InvalidToken, ValueError):
        return None


def _client() -> httpx.AsyncClient:
    """The client that asks GitHub. Tests put a fake transport here: no test calls github.com."""
    return httpx.AsyncClient(timeout=ASK_S, follow_redirects=False)


async def whoami(token: str) -> tuple[str, int | None]:
    """Ask GitHub whose token this is: (login, account number). 422 when GitHub says no, 502 when GitHub cannot be
    reached or gives an answer that names nobody. The token goes in the Authorization header only, and neither
    GitHub's words nor an error's own text are passed on: an error may quote what was sent."""
    headers = {
        "Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ScrutifAI",
    }
    try:
        async with _client() as client:
            r = await client.get(API_USER, headers=headers)
    except (httpx.HTTPError, OSError):
        raise HTTPException(502, AWAY) from None
    limited = r.status_code == 429 or (r.status_code == 403 and r.headers.get("x-ratelimit-remaining") == "0")
    if 400 <= r.status_code < 500 and not limited:
        raise HTTPException(422, SAID_NO)
    try:
        body = r.json() if r.status_code == 200 else None
    except ValueError:
        body = None
    login = body.get("login") if isinstance(body, dict) else None
    if not isinstance(login, str) or not _LOGIN.fullmatch(login):
        raise HTTPException(502, AWAY)
    account = body.get("id")
    return login, account if type(account) is int and 0 < account < 2**62 else None


def _state(row: GitHubToken | None) -> dict:
    """What the Account page shows. Never the token or a part of it."""
    if row is None:
        return {"connected": False, "login": None, "saved_at": None, "problem": None}
    if unseal(row.token_enc) is None:
        return {"connected": False, "login": None, "saved_at": None, "problem": UNREADABLE}
    return {"connected": True, "login": row.login, "saved_at": row.created_at.isoformat(), "problem": None}


async def state(db: AsyncSession, user: User) -> dict:
    out = _state(await db.get(GitHubToken, user.id, populate_existing=True))
    await db.commit()
    return out


async def save_token(db: AsyncSession, user: User, raw) -> dict:
    """Save the owner's token in place of any saved before, once GitHub has said whose it is. Returns `state`. 422 for
    what is not a token and when GitHub says no, 502 when GitHub cannot be reached, 503 with no secret to encrypt it
    with: nothing is saved then, and a token saved before stays."""
    uid = user.id
    try:
        token = clean_token(raw)
        sealed = seal(token)
        login, account = await whoami(token)
    except HTTPException:
        await db.rollback()
        raise
    now = datetime.now(timezone.utc)
    values = {"login": login, "account_id": account, "token_enc": sealed, "created_at": now}
    await db.execute(
        pg_insert(GitHubToken).values(user_id=uid, **values).on_conflict_do_update(index_elements=["user_id"], set_=values)
    )
    await db.commit()
    out = _state(await db.get(GitHubToken, uid, populate_existing=True))
    await db.commit()
    return out


async def remove_token(db: AsyncSession, user: User) -> dict:
    """Forget the owner's token. Returns `state` (not connected). Removing none is the same answer."""
    await db.execute(delete(GitHubToken).where(GitHubToken.user_id == user.id))
    await db.commit()
    return _state(None)


async def refresh(db: AsyncSession, sessions, hub, user_id: uuid.UUID) -> None:
    """The owner's token changed (saved or removed): every running computer of their teams with repositories is set
    up again, in the background. It gets the new token or loses the old one, and a repository that could not be
    copied before is tried again."""
    if not available():
        return
    rows = (
        await db.execute(
            select(Run.id, Team.repos).join(Team, Team.id == Run.team_id)
            .where(Run.user_id == user_id, Run.status == Status.running.value, Team.stopped_at.is_(None))
        )
    ).all()
    await db.commit()
    for run_id, repos in rows:
        if repos:
            set_up_soon(sessions, hub, run_id)


# -- the owner plugs repositories into a team that has started ----------------------------------------------


async def plug(db: AsyncSession, sessions, hub, team: Team, raw) -> dict:
    """Set a started team's repositories (the app's start form: this PC's helper makes the team, then the app names
    the repositories here). One system line in #team says so, each member whose computer runs is told in its owner
    block (a system line reaches no agent), and every running computer copies them in the background. The same list
    again writes nothing. Returns {"repos"}. 409 for a stopped team, 422 for a list that breaks the rules. Only for
    the signed-in owner: its route never takes a token."""
    from api import teams as team_api  # imports this module

    if team.stopped_at is not None:
        await db.rollback()
        raise HTTPException(409, "the team has stopped")
    try:
        repos = team_repos(raw)
    except HTTPException:
        await db.rollback()
        raise
    if list(team.repos or []) == repos:
        await db.rollback()
        return {"repos": repos}
    team.repos = repos
    tid = team.id
    runs = await team_api.members(db, tid)
    chat = [(r.id, r.team_label, r.team_role) for r in runs if r.status in team_api.CHAT_STATUSES]
    running = [r.id for r in runs if r.status == Status.running.value]
    team_api.add_system_line(
        db, tid, f"GitHub repositories of this team: {', '.join(repos)}" if repos
        else "This team has no GitHub repositories now"
    )
    await db.commit()
    for rid, label, role in chat:
        note = ("The owner plugged GitHub repositories into this team. " + rules_text(repos, label, role)).strip() if repos else (
            "The owner took the GitHub repositories out of this team. The folders on your computer stay as they are."
        )
        run = await db.get(Run, rid, with_for_update=True, populate_existing=True)
        run.last_activity_at = datetime.now(timezone.utc)
        await record_event(db, run, "user_message", {"text": note, "system": True})  # commits
    if repos:
        for rid in running:
            set_up_soon(sessions, hub, rid)
    return {"repos": repos}


# -- setting a computer up -----------------------------------------------------------------------------

EXEC_S = 20  # each command here is short: the copying itself runs in the background on the computer
HUB_MARGIN_S = 3.0
BUSY_TRIES = 20  # a computer that cannot take a command now (the owner has its desktop, two commands run) is asked again
BUSY_WAIT_S = 3.0
POLL_S = 5.0  # between two looks at how the copying goes
CLONE_MAX_S = 30 * 60  # after this long a repository still being copied gets a line, and the looking stops
LOG_TAIL = 600  # bytes of git's words read back for a repository that could not be copied
OLD_HOST_EXIT = 7  # the credential command's exit code when it was given nothing to write
_WAIT = ("already running", "has control of the desktop", "has not started yet")

# Reads the credential line from its standard input and puts it in CRED_FILE, mode 600, in one move. Exit 7 when it
# was given nothing: a host agent from before `RunExec.stdin` runs the command with no input.
CRED_COMMAND = (
    f"umask 077; mkdir -p {OWN_DIR} || exit 6; t={CRED_FILE}.new; cat > \"$t\" || exit 6; "
    f"if [ -s \"$t\" ]; then chmod 600 \"$t\" && mv -f -- \"$t\" {CRED_FILE} || exit 6; "
    f"else rm -f -- \"$t\"; exit {OLD_HOST_EXIT}; fi"
)
# Copies the repositories one after another, in the background. Arguments: the folder for its notes, then owner/name
# and name for each repository. A folder that is already there is left alone ("exists"). A copy lands in PARTIAL_DIR
# first and is moved when it is whole, so a computer that stops half way leaves no broken folder in REPOS_DIR. The
# address has no name and no token in it: git asks the credential helper.
CLONE_SCRIPT = (
    't="$1"; shift; i=0; '
    'while [ "$#" -ge 2 ]; do '
    f'd="{REPOS_DIR}/$2"; p="{PARTIAL_DIR}/$2"; '
    'if [ -e "$d" ]; then echo exists > "$t/$i.rc"; '
    'else rm -rf -- "$p"; '
    'if GIT_TERMINAL_PROMPT=0 git clone --quiet -- "https://github.com/$1.git" "$p" > "$t/$i.log" 2>&1 '
    '&& mv -- "$p" "$d" >> "$t/$i.log" 2>&1; then echo ok > "$t/$i.rc"; '
    'else echo failed > "$t/$i.rc"; rm -rf -- "$p"; fi; fi; '
    'i=$((i+1)); shift 2; done'
)


class _Gone(Exception):
    """The computer takes no more commands: it stopped, or its host is away."""


class _Busy(Exception):
    """The computer could not take a command for BUSY_TRIES tries."""


def credential_line(token: str) -> str:
    """The one line of the credential store file: git's own format for "this password for https://github.com"."""
    return f"https://x-access-token:{token}@github.com\n"


def noreply(login: str, account: int | None) -> str:
    """GitHub's no-reply address of an account: commits with it are shown as that account's."""
    return f"{account}+{login}@users.noreply.github.com" if account else f"{login}@users.noreply.github.com"


def start_command(repos: list[str], tag: str, *, login: str | None = None, account: int | None = None,
                  with_token: bool = False) -> str:
    """The command that sets git up on a computer and starts the copying in the background. No secret is in it.
    `with_token`: the credential file is there, so git is told to use it for github.com, and git's name and email
    are the owner's GitHub login and no-reply address. Without one the helper setting and an old credential file are
    removed (the owner took the token away, or never saved one). `tag`: a folder under /tmp for the copy's notes."""
    q = shlex.quote
    steps = [f"mkdir -p {q(REPOS_DIR)} {q(PARTIAL_DIR)} {q(tag)} || exit 9"]
    if with_token and login:
        steps.append(f"git config --global --replace-all {HELPER_KEY} {q('store --file=' + CRED_FILE)} || exit 8")
        steps.append(
            f"git config --global user.name {q(login)} && git config --global user.email {q(noreply(login, account))} "
            "|| exit 8"
        )
    else:
        steps.append(f"git config --global --unset-all {HELPER_KEY}; rm -f -- {q(CRED_FILE)}")
    args = " ".join(f"{q(r)} {q(r.split('/')[1])}" for r in repos)
    steps.append(f"nohup bash -c {q(CLONE_SCRIPT)} clone {q(tag)} {args} >/dev/null 2>&1 &")
    return "; ".join(steps)


def poll_command(tag: str, count: int) -> str:
    """One line per repository whose copy has ended: its number, ok | exists | failed, and the end of git's words in
    base64."""
    return (
        f"t={shlex.quote(tag)}; i=0; while [ \"$i\" -lt {int(count)} ]; do if [ -f \"$t/$i.rc\" ]; then "
        f"printf '%s %s %s\\n' \"$i\" \"$(cat \"$t/$i.rc\")\" \"$(tail -c {LOG_TAIL} \"$t/$i.log\" 2>/dev/null | base64 -w0)\"; "
        "fi; i=$((i+1)); done"
    )


def parse_poll(output: str) -> list[tuple[int, str, str]]:
    """`poll_command`'s lines as (number, state, git's words). Lines that are not its own are skipped."""
    out = []
    for line in str(output).splitlines():
        parts = line.split(" ", 2)
        if len(parts) < 2 or not parts[0].isdigit() or parts[1] not in ("ok", "exists", "failed"):
            continue
        try:
            said = base64.b64decode(parts[2], validate=True).decode(errors="replace") if len(parts) == 3 else ""
        except (binascii.Error, ValueError):
            said = ""
        out.append((int(parts[0]), parts[1], said))
    return out


def scrub(text: str, *secrets: str | None) -> str:
    """`text` on one line with every secret taken out: the given ones, anything with a GitHub token's shape, and
    the name and password part of any address."""
    text = " ".join(str(text).split())
    for secret in secrets:
        if secret:
            text = text.replace(secret, "***")
    return _USERINFO.sub(r"\1***@", _TOKEN_SHAPES.sub("***", text))


def why(said: str, has_token: bool) -> str:
    """Why a repository could not be copied, in plain words, from git's own."""
    low = said.lower()
    if "no space left" in low or "disk quota" in low:
        return "the computer has no room left for it."
    if any(k in low for k in ("could not resolve", "failed to connect", "timed out", "connection refused",
                              "network is unreachable", "connection reset", "returned error: 5")):
        return "GitHub could not be reached from the computer."
    if any(k in low for k in ("repository not found", "authentication failed", "could not read username",
                              "terminal prompts disabled", "returned error: 40", "invalid username or password",
                              "access denied", "permission to")):
        if has_token:
            return ("GitHub did not let the saved token read it, or it does not exist. Check the name, and that the "
                    "token may read this repository.")
        return ("it is private or does not exist. For a private repository, save a GitHub token on the Account page: "
                "it is copied then.")
    last = next((ln.strip() for ln in reversed(said.splitlines()) if ln.strip()), "")
    return f"git said: {last[:200]}" if last else "git gave no reason."


async def _exec(hub, host_name: str, run_id: uuid.UUID, command: str, stdin: str | None = None) -> dict:
    """One shell command on the computer through its host's exec (RunExec). `stdin`: what the command reads, kept out
    of every command line. Raises _Gone when the computer takes no more commands and _Busy when it could not take
    this one. An error's text is never passed on or logged."""
    for _ in range(BUSY_TRIES):
        msg = RunExec(
            req_id=uuid.uuid4().hex, run_id=str(run_id), kind="shell", command=command, timeout_s=EXEC_S,
            **({} if stdin is None else {"stdin": stdin}),
        )
        try:
            reply = await hub.command(host_name, msg, timeout=EXEC_S + HUB_MARGIN_S)
        except HostError:
            raise _Gone from None
        if reply.ok:
            return reply.data or {}
        if not any(k in (reply.error or "") for k in _WAIT):
            raise _Gone
        await asyncio.sleep(BUSY_WAIT_S)
    raise _Busy


async def _on_computer(hub, host_name: str, run_id: uuid.UUID, label: str, repos: list[str], token: str | None,
                       login: str | None, account: int | None, say) -> None:
    """Give the computer the token, set git up and start the copying, then look until every copy has ended. `say`
    writes one system line in #team."""
    try:
        with_token = token is not None
        if with_token:
            got = await _exec(hub, host_name, run_id, CRED_COMMAND, stdin=credential_line(token))
            if got.get("exit_code") != 0:
                with_token = False
                old = got.get("exit_code") == OLD_HOST_EXIT
                await say(
                    f"{label} could not be given the GitHub token: "
                    + ("this PC's ScrutifAI is older than this feature and needs an update. " if old else
                       "its computer could not keep it. ")
                    + "Public repositories are copied all the same."
                )
        tag = f"/tmp/scrutifai-repos-{uuid.uuid4().hex[:12]}"
        got = await _exec(
            hub, host_name, run_id, start_command(repos, tag, login=login, account=account, with_token=with_token)
        )
        if got.get("exit_code") != 0:
            await say(f"{label} could not set git up for the team's repositories: {why(str(got.get('output', '')), with_token)}")
            return
        left = dict(enumerate(repos))
        deadline = asyncio.get_running_loop().time() + CLONE_MAX_S
        while left:
            await asyncio.sleep(POLL_S)
            try:
                got = await _exec(hub, host_name, run_id, poll_command(tag, len(repos)))
            except _Busy:
                got = {}
            for number, how, said in parse_poll(got.get("output", "")):
                repo = left.pop(number, None)
                if repo is not None and how == "failed":
                    await say(f"{label} could not copy {repo} from GitHub: {why(said, with_token)}")
            if left and asyncio.get_running_loop().time() > deadline:
                for repo in left.values():
                    await say(
                        f"{label} is still copying {repo} from GitHub after {CLONE_MAX_S // 60} minutes. Look at "
                        f"{folder(repo)} on its screen."
                    )
                return
    except _Gone:
        log.info("run %s: git set-up ended early: the computer takes no more commands", run_id)
    except _Busy:
        await say(
            f"{label} was busy for too long, so the team's repositories were not copied to it. Ask its agent to copy "
            "them, or stop the team and start it again."
        )


async def set_up(sessions, hub, run_id: uuid.UUID) -> None:
    """Set one computer up for its team's repositories (see the module doc). Does nothing for a computer that is not
    running, is in no team, or whose team named none, and nothing where repositories are not available. `sessions`:
    a database session per unit of work (api.hosts._sessions): none is held while the computer works."""
    if not available():
        return
    async with sessions() as db:
        run = await db.get(Run, run_id, populate_existing=True)
        team = await db.get(Team, run.team_id, populate_existing=True) if run is not None and run.team_id else None
        repos = repos_of(team)
        if not repos or run.status != Status.running.value or team.stopped_at is not None:
            await db.rollback()
            return
        label, team_id = run.team_label, team.id
        host = await db.get(Host, run.host_id) if run.host_id is not None else None
        host_name = host.name if host is not None else None
        row = await db.get(GitHubToken, run.user_id, populate_existing=True)
        token = unseal(row.token_enc) if row is not None else None
        login, account = (row.login, row.account_id) if token is not None else (None, None)
        await db.commit()
    if host_name is None:
        return

    async def say(text: str) -> None:
        from api import teams as team_api  # imports this module

        async with sessions() as db:
            team_api.add_system_line(db, team_id, scrub(text, token))
            await db.commit()

    await _on_computer(hub, host_name, run_id, label, repos, token, login, account, say)


_TASKS: set[asyncio.Task] = set()
_busy: set[uuid.UUID] = set()  # computers being set up now
_again: set[uuid.UUID] = set()  # of those, the ones asked for again meanwhile: set up once more when this one ends


async def _guarded(sessions, hub, run_id: uuid.UUID) -> None:
    """`set_up`, one at a time per computer, and never raising: an error's own text could quote what was sent, so
    only its kind is logged."""
    if run_id in _busy:
        _again.add(run_id)
        return
    _busy.add(run_id)
    try:
        while True:
            _again.discard(run_id)
            try:
                await set_up(sessions, hub, run_id)
            except Exception as e:  # noqa: BLE001
                log.error("run %s: git set-up failed: %s", run_id, type(e).__name__)
            if run_id not in _again:
                return
    finally:
        _busy.discard(run_id)
        _again.discard(run_id)


def set_up_soon(sessions, hub, run_id) -> None:
    """Start `set_up` for a computer in a task of its own, so nothing waits for it."""
    if not available():
        return
    try:
        rid = uuid.UUID(str(run_id))
    except ValueError:
        return
    task = asyncio.get_running_loop().create_task(_guarded(sessions, hub, rid))
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)
