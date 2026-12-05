"""Gzip negotiation for large read-only trip JSON responses."""

import re

from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

_TRIP_JSON_PATH = re.compile(r"^/api/trips(?:/[^/]+(?:/revisions)?)?/?$")


def accepts_gzip(accept_encoding: str) -> bool:
    """Return whether the header explicitly allows gzip, honouring q=0."""
    explicit: bool | None = None
    wildcard = False

    for entry in accept_encoding.split(","):
        coding, _, parameters = entry.partition(";")
        coding = coding.strip().lower()
        quality = 1.0
        for parameter in parameters.split(";"):
            name, _, value = parameter.partition("=")
            if name.strip().lower() == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0

        if coding in ("gzip", "x-gzip"):
            explicit = quality > 0
        elif coding == "*" and quality > 0:
            wildcard = True

    return wildcard if explicit is None else explicit


class TripJsonGZipMiddleware:
    """Compress only GET trip JSON reads and leave every other response untouched."""

    def __init__(self, app: ASGIApp, minimum_size: int = 500) -> None:
        self.app = app
        self.gzip_app = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not self._is_eligible(scope):
            await self.app(scope, receive, send)
            return

        async def send_with_vary(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(raw=message.setdefault("headers", []))
                if "accept-encoding" not in headers.get("vary", "").lower():
                    headers.add_vary_header("Accept-Encoding")
            await send(message)

        accept_encoding = Headers(scope=scope).get("accept-encoding", "")
        if accepts_gzip(accept_encoding):
            # Starlette's matcher is case-sensitive; hand it a normalized header.
            gzip_scope = {
                **scope,
                "headers": [
                    (name, value)
                    for name, value in scope["headers"]
                    if name.lower() != b"accept-encoding"
                ]
                + [(b"accept-encoding", b"gzip")],
            }
            await self.gzip_app(gzip_scope, receive, send_with_vary)
        else:
            await self.app(scope, receive, send_with_vary)

    @staticmethod
    def _is_eligible(scope: Scope) -> bool:
        return (
            scope["type"] == "http"
            and scope["method"] == "GET"
            and _TRIP_JSON_PATH.fullmatch(scope["path"]) is not None
        )
