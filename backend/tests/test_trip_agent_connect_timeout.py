from __future__ import annotations

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import Timeout
from openai import DEFAULT_TIMEOUT
from pydantic_ai.models.google import GoogleModel
from pydantic_ai.models.ollama import OllamaModel
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.google import GoogleProvider
from pydantic_ai.providers.ollama import OllamaProvider
from pydantic_ai.providers.openai_compatible import OpenAICompatibleProvider
from pydantic_ai.settings import ModelSettings
from pydantic_ai.toolsets import FunctionToolset

from app.agent.runner import TripAgentRunner, _trip_agent_connect_timeout

if isinstance(DEFAULT_TIMEOUT, Timeout):
    import httpx as sdk_httpx
else:
    import httpx2 as sdk_httpx


def _model(base_url: str = "https://example.test/v1", **settings) -> OpenAIChatModel:
    return OpenAIChatModel(
        "test-model",
        provider=OpenAICompatibleProvider(
            "test", base_url=base_url, api_key="test-key"
        ),
        settings=ModelSettings(**settings) if settings else None,
    )


def test_connect_timeout_widens_only_the_default_https_window():
    model = _model()
    assert _trip_agent_connect_timeout(model) == Timeout(
        connect=12.0, read=600.0, write=600.0, pool=600.0
    )
    assert model.provider.client.max_retries == 2
    assert _trip_agent_connect_timeout(_model("http://localhost:8000/v1")) is None
    assert _trip_agent_connect_timeout(_model(timeout=30.0)) is None
    assert (
        _trip_agent_connect_timeout(
            GoogleModel("gemini-3.8-flash", provider=GoogleProvider(api_key="k"))
        )
        is None
    )
    assert (
        _trip_agent_connect_timeout(
            OllamaModel(
                "qwen2.5:3b", provider=OllamaProvider(base_url="http://localhost:11434")
            )
        )
        is None
    )


@pytest.mark.asyncio
async def test_connect_timeout_leaves_explicit_sdk_timeouts_alone():
    async with sdk_httpx.AsyncClient(
        timeout=sdk_httpx.Timeout(30.0, connect=3.0)
    ) as client:
        custom = OpenAIChatModel(
            "test-model",
            provider=OpenAICompatibleProvider(
                "test",
                base_url="https://example.test/v1",
                api_key="test-key",
                http_client=client,
            ),
        )
        assert _trip_agent_connect_timeout(custom) is None

    async with sdk_httpx.AsyncClient(
        timeout=sdk_httpx.Timeout(30.0, connect=5.0)
    ) as client:
        custom_read = OpenAIChatModel(
            "test-model",
            provider=OpenAICompatibleProvider(
                "test",
                base_url="https://example.test/v1",
                api_key="test-key",
                http_client=client,
            ),
        )
        assert _trip_agent_connect_timeout(custom_read) is None


def _sse(payload: dict) -> bytes:
    return f"data: {json.dumps(payload)}\n\n".encode()


_CHUNKS = [
    {
        "id": "chunk-1",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "test-model",
        "choices": [
            {
                "index": 0,
                "delta": {"role": "assistant", "content": "Hello"},
                "finish_reason": None,
            }
        ],
    },
    {
        "id": "chunk-1",
        "object": "chat.completion.chunk",
        "created": 0,
        "model": "test-model",
        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    },
]


class _EmptyToolset:
    def __init__(self, **_kwargs):
        self.loaded_toolsets = set()

    def filtered(self, _predicate):
        return FunctionToolset()


@pytest.mark.asyncio
async def test_trip_agent_turn_uses_widened_connect_timeout_on_the_transport():
    seen_timeouts = []
    requests = []

    def phase(timeout, name):
        if isinstance(timeout, dict):
            return timeout[name]
        return getattr(timeout, name)

    async def handler(request):
        timeout = request.extensions["timeout"]
        seen_timeouts.append(
            {
                name: phase(timeout, name)
                for name in ("connect", "read", "write", "pool")
            }
        )
        requests.append(request)
        if phase(timeout, "connect") <= 5.0:
            raise sdk_httpx.ConnectTimeout(
                "synthetic TLS handshake took over 5 seconds"
            )
        body = b"".join(_sse(chunk) for chunk in _CHUNKS) + b"data: [DONE]\n\n"
        return sdk_httpx.Response(
            200, headers={"content-type": "text/event-stream"}, content=body
        )

    client = sdk_httpx.AsyncClient(
        timeout=DEFAULT_TIMEOUT, transport=sdk_httpx.MockTransport(handler)
    )
    model = OpenAIChatModel(
        "test-model",
        provider=OpenAICompatibleProvider(
            "test",
            base_url="https://example.test/v1",
            api_key="test-key",
            http_client=client,
        ),
    )
    runner = TripAgentRunner(model=model)

    @asynccontextmanager
    async def fake_user_ctx(**_kwargs):
        yield

    fake_session = AsyncMock()
    requester_result = MagicMock()
    requester_result.scalars.return_value.first.return_value = None
    fake_session.execute.return_value = requester_result

    with (
        patch("app.agent.runner.acquire_turn_lock", AsyncMock(return_value=True)),
        patch("app.agent.runner.release_turn_lock", AsyncMock()),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.agent.runner.TripService.get_trip",
            AsyncMock(return_value=SimpleNamespace(destination="Tokyo")),
        ),
        patch(
            "app.agent.runner.TripService.get_document",
            return_value=SimpleNamespace(),
        ),
        patch(
            "app.agent.runner.ItineraryValidator.validate_itinerary", return_value=[]
        ),
        patch(
            "app.agent.runner.ExpenseService.list_expenses", AsyncMock(return_value=[])
        ),
        patch("app.agent.runner.build_system_prompt", return_value="sys"),
        patch("app.agent.runner.build_trip_digest", return_value="digest"),
        patch("app.agent.runner.get_session_history", AsyncMock(return_value=[])),
        patch("app.agent.runner.append_session_message", AsyncMock()),
        patch("app.agent.runner.with_user_context", new=fake_user_ctx),
        patch("app.agent.runner.InstrumentedMCPToolset", new=_EmptyToolset),
    ):
        events = []
        try:
            async for event in runner.run_turn(
                "trip-1", SimpleNamespace(id="user-1"), fake_session, "hello"
            ):
                events.append(event)
        finally:
            await client.aclose()

    assert [event.event for event in events].count("turn_done") == 1
    assert not any(event.event == "error" for event in events)
    assert seen_timeouts == [
        {"connect": 12.0, "read": 600.0, "write": 600.0, "pool": 600.0}
    ]
    assert len(requests) == 1
