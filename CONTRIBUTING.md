# Contributing to ScrutifAI

Thank you for looking at the code. This page says how to help, how to build and test, and under which terms we take changes.

## Ways to help

- **A bug or an idea:** [open an issue](https://github.com/scrutifai/scrutifai/issues/new/choose).
- **A question, or something you made:** [Discussions](https://github.com/scrutifai/scrutifai/discussions).
- **A first change to the code:** pick an issue with the label [good first issue](https://github.com/scrutifai/scrutifai/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Write in it that you are working on it. Each one names the files and how to check the result.
- **A new program for the computers:** an app pack is two small files. See [images/packs/README.md](images/packs/README.md).
- **A security problem:** do not open an issue. See [SECURITY.md](SECURITY.md).

For a bigger change, open an issue first, so we can agree on it before you spend time on it.

Everyone here follows our [code of conduct](CODE_OF_CONDUCT.md).

## Licence of your changes

There is nothing to sign, and you keep the rights to your own work. When you open a pull request, you agree to these terms for the change in it:

- **`cli/`, `desktop/`, `sdk/` and `integrations/`:** your change is under the MIT licence, like the folder it is in.
- **Everything else:** you license your change to us under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). We publish it here as part of ScrutifAI, under the GNU Affero General Public License, version 3 only. The Apache licence also lets us use it in our hosted service, where the open code runs next to private parts, and offer it under other licences.
- You wrote the change yourself, or you have the right to send it under these terms.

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
