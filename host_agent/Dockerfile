# scrutifai-host-agent:v1. Built from the repo root: docker compose -f deploy/host/docker-compose.yml build
# It needs /var/run/docker.sock mounted and makes outbound connections only.
FROM python:3.11-slim

RUN pip install --no-cache-dir uv==0.13.7
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY core core
COPY host_agent host_agent

ENV PATH=/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1
CMD ["python", "-m", "host_agent.main"]
