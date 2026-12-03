"""Tests for Streamable HTTP MCP mounting, lifespan task group, and MCP_ALLOWED_HOSTS."""

from types import SimpleNamespace

import pytest
from app.core.security import create_access_token
from app.mcp.auth import get_mcp_allowed_hosts, verify_origin_and_host
from fastapi.testclient import TestClient
from mcp.server.fastmcp import Context
from starlette.requests import Request

_HTTP_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Host": "localhost:8000",
}
_INITIALIZE = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {"name": "pytest", "version": "1.0"},
    },
}
_AUTH_PROBE = "_auth_probe"


@pytest.fixture(autouse=True)
def _no_live_currency_rates(monkeypatch):
    """Keep app lifespan hermetic: never call the live exchange-rate API."""

    async def fake_rates(base: str) -> dict[str, float]:
        return {"EUR": 1.0}

    monkeypatch.setattr("app.engine.currency.fetch_live_rates", fake_rates)


async def _auth_probe(ctx: Context) -> str:
    from app.mcp.context import get_user_context

    user_ctx = await get_user_context(ctx)
    return user_ctx.auth_mode


def _make_request(host: str | None = None, origin: str | None = None) -> Request:
    headers: list[tuple[bytes, bytes]] = []
    if host is not None:
        headers.append((b"host", host.encode("latin-1")))
    if origin is not None:
        headers.append((b"origin", origin.encode("latin-1")))
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/mcp",
        "headers": headers,
    }
    return Request(scope)


def _open_mcp_session(client: TestClient) -> dict[str, str]:
    resp = client.post("/mcp", json=_INITIALIZE, headers=_HTTP_HEADERS)
    assert resp.status_code == 200, resp.text
    headers = {
        **_HTTP_HEADERS,
        "mcp-session-id": resp.headers["mcp-session-id"],
    }
    initialized = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=headers,
    )
    assert initialized.status_code == 202, initialized.text
    return headers


def test_mcp_transport_security_allows_bare_and_port_qualified_hosts(monkeypatch):
    from contextlib import asynccontextmanager

    from app.mcp import server
    from fastapi import FastAPI
    from mcp.server.fastmcp import FastMCP

    monkeypatch.setattr(
        server, "get_mcp_allowed_hosts", lambda: ["paladio.example.com", "::1"]
    )
    transport_security = server._build_transport_security()
    assert "[::1]" in transport_security.allowed_hosts
    assert "[::1]:*" in transport_security.allowed_hosts
    assert "http://[::1]" in transport_security.allowed_origins
    assert "http://[::1]:*" in transport_security.allowed_origins
    assert "https://[::1]" in transport_security.allowed_origins
    assert "https://[::1]:*" in transport_security.allowed_origins

    test_mcp = FastMCP(
        name="transport-security-test", transport_security=transport_security
    )
    test_mcp.settings.streamable_http_path = "/mcp"

    @asynccontextmanager
    async def lifespan(_app):
        async with test_mcp.session_manager.run():
            yield

    test_app = FastAPI(lifespan=lifespan)
    test_app.mount("/", test_mcp.streamable_http_app())

    initialize = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "pytest", "version": "1.0"},
        },
    }

    with TestClient(test_app, base_url="http://localhost") as client:

        def post(host: str, origin: str):
            return client.post(
                "/mcp",
                json=initialize,
                headers={
                    "Accept": "application/json, text/event-stream",
                    "Host": host,
                    "Origin": origin,
                },
            )

        assert (
            post("paladio.example.com", "https://paladio.example.com").status_code
            == 200
        )
        assert (
            post("paladio.example.com", "http://paladio.example.com").status_code == 200
        )
        assert (
            post(
                "paladio.example.com:443", "https://paladio.example.com:443"
            ).status_code
            == 200
        )

        bad_host = post("evil.example.com", "https://paladio.example.com")
        assert bad_host.status_code == 421
        assert bad_host.text == "Invalid Host header"

        bad_origin = post("paladio.example.com", "https://evil.example.com")
        assert bad_origin.status_code == 403
        assert bad_origin.text == "Invalid Origin header"


def test_verify_origin_and_host_defaults(monkeypatch):
    monkeypatch.delenv("MCP_ALLOWED_HOSTS", raising=False)
    assert verify_origin_and_host(_make_request(host="localhost:8000")) is True
    assert verify_origin_and_host(_make_request(host="127.0.0.1:8000")) is True
    assert (
        verify_origin_and_host(
            _make_request(
                host="paladio.example.com", origin="https://paladio.example.com"
            )
        )
        is False
    )


def test_verify_origin_and_host_with_mcp_allowed_hosts(monkeypatch):
    monkeypatch.setenv("MCP_ALLOWED_HOSTS", "paladio.example.com, travel.lan:8443")
    hosts = get_mcp_allowed_hosts()
    assert set(hosts) == {
        "localhost",
        "127.0.0.1",
        "0.0.0.0",
        "::1",
        "paladio.example.com",
        "travel.lan",
    }

    assert (
        verify_origin_and_host(
            _make_request(
                host="paladio.example.com", origin="https://paladio.example.com"
            )
        )
        is True
    )
    assert (
        verify_origin_and_host(
            _make_request(host="travel.lan:443", origin="https://evil.example.com")
        )
        is False
    )


def test_mcp_http_initialize_uses_lifespan_session_manager():
    from app.main import app

    with TestClient(app, base_url="http://localhost") as client:
        assert client.get("/health").status_code == 200
        resp = client.post("/mcp", json=_INITIALIZE, headers=_HTTP_HEADERS)
        assert resp.status_code == 200, resp.text
        assert "paladio" in resp.text

        # Exact mount path is /mcp; /mcp/ only redirects to it.
        redirect = client.post(
            "/mcp/", json=_INITIALIZE, headers=_HTTP_HEADERS, follow_redirects=False
        )
        assert redirect.status_code == 307
        assert redirect.headers["location"].rstrip("/").endswith("/mcp")

    # Entering FastAPI lifespan a second time in the same process (pytest TestClient) must succeed.
    with TestClient(app, base_url="http://localhost") as client2:
        resp2 = client2.post("/mcp", json=_INITIALIZE, headers=_HTTP_HEADERS)
    assert resp2.status_code == 200, resp2.text
    assert "paladio" in resp2.text


def test_mcp_http_requires_jwt_and_enforces_allowed_host(monkeypatch):
    import app.mcp.auth as mcp_auth
    import app.mcp.context as mcp_context
    from app.main import app
    from app.mcp.server import mcp

    class _FakeSession:
        async def close(self):
            pass

    class _FakeUserRepository:
        def __init__(self, session):
            pass

        async def get_by_id(self, user_id: str):
            return SimpleNamespace(id=user_id, is_active=True)

    monkeypatch.setattr(mcp_auth, "SqlUserRepository", _FakeUserRepository)
    monkeypatch.setattr(mcp_context, "async_session", lambda: _FakeSession())

    mcp.add_tool(_auth_probe, name=_AUTH_PROBE, description="Authentication probe")
    try:
        with TestClient(app, base_url="http://localhost") as client:
            headers = _open_mcp_session(client)
            call = {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": _AUTH_PROBE, "arguments": {}},
            }

            anonymous = client.post("/mcp", json=call, headers=headers)
            assert anonymous.status_code == 200, anonymous.text
            assert '"isError":true' in anonymous.text
            assert "Authentication required" in anonymous.text

            invalid = client.post(
                "/mcp",
                json=call,
                headers={**headers, "Authorization": "Bearer not-a-jwt"},
            )
            assert invalid.status_code == 200, invalid.text
            assert '"isError":true' in invalid.text
            assert "Invalid or expired" in invalid.text

            valid = client.post(
                "/mcp",
                json=call,
                headers={
                    **headers,
                    "Authorization": f"Bearer {create_access_token('usr_test')}",
                },
            )
            assert valid.status_code == 200, valid.text
            assert '"isError":false' in valid.text
            assert '"result":"jwt"' in valid.text

            bad_host = client.post(
                "/mcp", json=call, headers={**headers, "Host": "evil.example.com"}
            )
            assert bad_host.status_code == 421
            assert bad_host.text == "Invalid Host header"

            bad_origin = client.post(
                "/mcp",
                json=call,
                headers={**headers, "Origin": "https://evil.example.com"},
            )
            assert bad_origin.status_code == 403
            assert bad_origin.text == "Invalid Origin header"
    finally:
        mcp.remove_tool(_AUTH_PROBE)
