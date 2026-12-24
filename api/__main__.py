"""`python -m api`: the server, listening where the settings say. The default is this PC only (127.0.0.1:8000,
SCRUTIFAI_LISTEN_HOST and SCRUTIFAI_LISTEN_PORT)."""

import uvicorn

from core.settings import settings


def main() -> None:
    uvicorn.run("api.main:app", host=settings.listen_host, port=settings.listen_port)


if __name__ == "__main__":
    main()
