from fastapi import Request

from core.settings import settings


def client_ip(request: Request) -> str:
    header = settings.journey_ip_header
    if header:
        value = request.headers.get(header)
        if value:
            return value.split(",")[0].strip()
    return request.client.host if request.client else ""
