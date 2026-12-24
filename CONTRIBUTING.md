# Contributing to ScrutifAI

Thank you for looking at the code. This page says how to build and test it, and under which terms we take changes.

## Report a problem

- A bug or an idea: open an issue in this repository.
- A security problem: do not open an issue. See [SECURITY.md](SECURITY.md).

## Licence of your changes

A change is under the same licence as the part it touches:

- `cli/`, `desktop/`, `sdk/` and `integrations/`: MIT.
- everything else: GNU Affero General Public License, version 3 only.

## Contributor agreement

Before we can merge a change from outside, its author signs a contributor licence agreement. It lets ScrutifAI use the change in the hosted service, where the open code runs next to private parts, and offer the code under other licences as well. You keep the rights to your own work.

The text of the agreement is not published yet. Until it is, we cannot merge pull requests from outside. Issues are welcome now.

## Build and test

You need Docker, Python 3.11 with [uv](https://docs.astral.sh/uv/), and Node 20.3 or newer.

### The server (`api`, `core`, `worker`, `db`, `host_agent`, `proxy`)

The tests use a Postgres database. This starts one on `127.0.0.1:5432` with the test database in it:

```
docker compose -f deploy/dev/docker-compose.yml up -d
uv sync --frozen
uv run python -m pytest
```

Tests that need a running Docker daemon or real containers are left out by default (the marks `docker` and `e2e` in `pyproject.toml`).

`tests/test_boundary.py` checks that the open code imports nothing of the private add-on of the hosted service. It must pass.

### The web app (`web`)

```
cd web
npm ci
npm test
npm run lint
npm run build
```

### The command-line tool (`cli`)

```
cd cli
npm ci
npm test
npm run typecheck
```

### The Windows app (`desktop`)

```
cd desktop
npm ci
npm test
```

`npm run dist` builds the installer. It runs on Windows only.

### The kits (`sdk`)

```
cd sdk/typescript
npm ci
npm test
```

```
cd sdk/python
uv sync
uv run python -m pytest
```

### The images

"Build the images" in [docs/install.md](docs/install.md) has the three build commands.

## A pull request

- Keep it to one change.
- Add or change tests with the code.
- Say what you ran and what the result was.
