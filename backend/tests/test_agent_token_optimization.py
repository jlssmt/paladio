from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from app.agent.prompts import build_trip_digest
from app.agent.runner import (
    TripAgentRunner,
    _carryover_domains,
    _sum_expenses_in_currency,
)
from app.agent.toolsets import (
    CORE_TOOLS,
    detect_domain_toolsets,
    get_allowed_tool_names,
    get_domains_for_tools,
)
from app.domain.schemas.itinerary_document import ItineraryDocument
from app.engine import currency as fx
from app.mcp.tools.pois import _extract_poi_items
from app.services.llm_service import LLMConfig, LLMService
from pydantic_ai.models.test import TestModel


def _session_without_requester() -> AsyncMock:
    session = AsyncMock()
    result = MagicMock()
    result.scalars.return_value.first.return_value = None
    session.execute.return_value = result
    return session


def test_agent_expense_total_uses_canonical_trip_currency(monkeypatch):
    """Mixed-currency expenses are converted before the digest labels the total."""
    monkeypatch.setattr(fx, "_RATES_CACHE", {})
    fx.set_cached_rates("EUR", {"GBP": 0.8})
    expenses = [
        SimpleNamespace(amount=100.0, currency="EUR"),
        SimpleNamespace(amount=100.0, currency="GBP"),
    ]

    total = _sum_expenses_in_currency(expenses, "GBP")
    assert total == 180.0

    doc = ItineraryDocument(
        days=[],
        travel_constraints={"budget": 500.0, "currency": "GBP"},
    )
    trip = SimpleNamespace(
        id="trip-1",
        title="London",
        destination="London",
        start_date="2026-06-01",
        end_date="2026-06-02",
        revision=0,
        itinerary_data={},
    )
    digest = build_trip_digest(
        doc=doc,
        trip=trip,
        expenses_total=total,
        expenses_currency="GBP",
    )
    assert "Expenses logged: 180.00 GBP" in digest


def test_detect_domain_toolsets_does_not_overactivate_on_dining():
    """Verifies meal/dining prompts do not load the bulky itinerary_advanced toolset."""
    prompt = "Recommend and add an authentic local dinner spot near our last stop."
    domains = detect_domain_toolsets(prompt)
    assert "itinerary_advanced" not in domains

    allowed = get_allowed_tool_names(domains)
    assert allowed == set(CORE_TOOLS)
    assert len(allowed) == len(CORE_TOOLS)
    assert len(allowed) <= 22


def test_trip_digest_identifies_requesting_participant():
    """The model can resolve 'me/mich' to the linked participant id."""
    doc = ItineraryDocument(days=[], travel_constraints={"currency": "EUR"})
    trip = SimpleNamespace(
        id="trip-1",
        title="Bangkok",
        destination="Bangkok",
        start_date="2026-12-01",
        end_date="2026-12-05",
        revision=0,
        itinerary_data={},
    )

    digest = build_trip_digest(
        doc=doc,
        trip=trip,
        requester=SimpleNamespace(id="part_me", name="Alice"),
    )

    assert "You are speaking with participant Alice (id: part_me)." in digest


def test_detect_domain_toolsets_routes_german_expense_message():
    """Verifies German expense wording routes to the expenses toolset."""
    prompt = (
        "Kannst du auch Ausgaben bearbeiten? "
        "Grab vom Flughafen zum Hotel hat 1064 THB gekostet"
    )
    domains = detect_domain_toolsets(prompt)
    assert "expenses" in domains
    assert "add_expense" in get_allowed_tool_names(domains)


def test_domain_carryover_drops_after_unused_turn():
    """A domain carries one turn and is dropped if that turn did not use it."""
    used = {"metadata": {"active_domains": ["expenses"]}}
    unused = {
        "metadata": {
            "active_domains": sorted(get_domains_for_tools(["get_trip_overview"]))
        }
    }

    assert _carryover_domains([used]) == {"expenses"}
    assert _carryover_domains([used, unused]) == set()
    assert get_domains_for_tools(["add_expense"]) == {"expenses"}


def test_poi_extraction_compacts_payload():
    """Verifies descriptions are capped and opening hours are compacted to conserve prompt tokens."""
    long_desc = "A" * 300
    mock_raw = [
        {
            "poi_id": "poi_123",
            "name": "Local Ramen",
            "category": "restaurant",
            "lat": 35.68,
            "lng": 139.76,
            "cost_eur": 12.0,
            "description": long_desc,
            "opening_hours": {"monday": "10:00-22:00", "tuesday": "10:00-22:00"},
        }
    ]
    extracted = _extract_poi_items(mock_raw)
    assert len(extracted) == 1
    item = extracted[0]
    assert len(item["description"]) <= 125
    assert item["description"].endswith("...")
    assert isinstance(item["opening_hours"], str)
    assert "get_poi_details" in item["opening_hours"]


@pytest.mark.asyncio
@pytest.mark.parametrize("ollama_cloud", [False, True])
async def test_agent_runner_configures_model_settings(monkeypatch, ollama_cloud):
    monkeypatch.setenv("TRIP_AGENT_MAX_TOKENS", "768")
    model = (
        LLMService.create_model(
            LLMConfig(
                provider="custom_openai",
                model="deepseek-v4.1-flash",
                base_url="https://ollama.com/v1",
                api_key="test-key",
            )
        )
        if ollama_cloud
        else TestModel()
    )
    runner = TripAgentRunner(model=model)

    captured_settings = None

    class MockAgent:
        def __init__(self, *args, **kwargs):
            nonlocal captured_settings
            captured_settings = kwargs.get("model_settings")

        def run_stream(self, *args, **kwargs):
            class StreamCtx:
                async def __aenter__(self):
                    class StreamRes:
                        async def stream_text(self, delta=True):
                            if False:
                                yield ""

                    return StreamRes()

                async def __aexit__(self, *exc):
                    pass

            return StreamCtx()

    mock_trip = MagicMock()
    mock_trip.id = "test_trip"
    mock_trip.destination = "Tokyo"
    mock_trip.revision = 0
    mock_trip.start_date = "2026-11-01"
    mock_trip.end_date = "2026-11-02"

    mock_user = MagicMock()
    mock_user.id = "u_1"

    mock_doc = MagicMock()
    mock_doc.days = []
    mock_doc.currency = "EUR"

    mock_session = _session_without_requester()

    with (
        patch("app.agent.runner.acquire_turn_lock", return_value=True),
        patch("app.agent.runner.release_turn_lock", return_value=None),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_trip",
            return_value=mock_trip,
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_document",
            return_value=mock_doc,
        ),
        patch(
            "app.application.trip_editing.expense_service.ExpenseService.list_expenses",
            return_value=[],
        ),
        patch("app.agent.runner.get_session_history", return_value=[]),
        patch("app.agent.runner.append_session_message", return_value=None),
        patch("app.agent.runner.Agent", side_effect=MockAgent),
    ):
        events = []
        async for ev in runner.run_turn(
            trip_id="test_trip",
            user=mock_user,
            session=mock_session,
            user_message="Hello",
        ):
            events.append(ev)

        assert captured_settings is not None
        assert captured_settings.get("max_tokens") == 768
        assert captured_settings.get("openai_reasoning_effort") == (
            "max" if ollama_cloud else None
        )
        assert (
            "extra_body" not in captured_settings
            or captured_settings.get("extra_body") is None
        )


@pytest.mark.asyncio
async def test_agent_runner_configures_extra_body_for_ollama():
    """Verifies TripAgentRunner passes extra_body with options and keep_alive ONLY for OllamaModel."""
    from pydantic_ai.models.ollama import OllamaModel
    from pydantic_ai.providers.ollama import OllamaProvider

    ollama_model = OllamaModel(
        "qwen2.5:3b", provider=OllamaProvider(base_url="http://localhost:11434")
    )
    runner = TripAgentRunner(model=ollama_model)

    captured_settings = None

    class MockAgent:
        def __init__(self, *args, **kwargs):
            nonlocal captured_settings
            captured_settings = kwargs.get("model_settings")

        def run_stream(self, *args, **kwargs):
            class StreamCtx:
                async def __aenter__(self):
                    class StreamRes:
                        async def stream_text(self, delta=True):
                            if False:
                                yield ""

                    return StreamRes()

                async def __aexit__(self, *exc):
                    pass

            return StreamCtx()

    mock_trip = MagicMock()
    mock_trip.id = "test_trip_ollama"
    mock_trip.destination = "Madrid"
    mock_trip.revision = 0
    mock_trip.start_date = "2026-11-01"
    mock_trip.end_date = "2026-11-02"

    mock_user = MagicMock()
    mock_user.id = "u_1"

    mock_doc = MagicMock()
    mock_doc.days = []
    mock_doc.currency = "EUR"

    mock_session = _session_without_requester()

    with (
        patch("app.agent.runner.acquire_turn_lock", return_value=True),
        patch("app.agent.runner.release_turn_lock", return_value=None),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_trip",
            return_value=mock_trip,
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_document",
            return_value=mock_doc,
        ),
        patch(
            "app.application.trip_editing.expense_service.ExpenseService.list_expenses",
            return_value=[],
        ),
        patch("app.agent.runner.get_session_history", return_value=[]),
        patch("app.agent.runner.append_session_message", return_value=None),
        patch("app.agent.runner.Agent", side_effect=MockAgent),
    ):
        events = []
        async for ev in runner.run_turn(
            trip_id="test_trip_ollama",
            user=mock_user,
            session=mock_session,
            user_message="Hello",
        ):
            events.append(ev)

        assert captured_settings is not None
        assert "extra_body" in captured_settings
        extra_body = captured_settings["extra_body"]
        assert "options" in extra_body
        assert "keep_alive" in extra_body


@pytest.mark.asyncio
async def test_agent_runner_handles_rate_limit_error():
    """Verifies that HTTP 413 / 429 rate limit exceptions yield a clear RATE_LIMIT_EXCEEDED event."""
    runner = TripAgentRunner()
    runner.model = TestModel()

    mock_trip = MagicMock()
    mock_trip.id = "test_trip"
    mock_trip.destination = "Tokyo"
    mock_trip.revision = 0
    mock_trip.start_date = "2026-11-01"
    mock_trip.end_date = "2026-11-02"

    mock_user = MagicMock()
    mock_user.id = "u_1"

    mock_doc = MagicMock()
    mock_doc.days = []
    mock_doc.currency = "EUR"

    mock_session = _session_without_requester()

    with (
        patch("app.agent.runner.acquire_turn_lock", return_value=True),
        patch("app.agent.runner.release_turn_lock", return_value=None),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_trip",
            return_value=mock_trip,
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_document",
            return_value=mock_doc,
        ),
        patch(
            "app.application.trip_editing.expense_service.ExpenseService.list_expenses",
            return_value=[],
        ),
        patch("app.agent.runner.get_session_history", return_value=[]),
    ):

        class FailingAgent:
            def __init__(self, *args, **kwargs):
                pass

            def run_stream(self, *args, **kwargs):
                class StreamCtx:
                    async def __aenter__(self):
                        raise RuntimeError(
                            "statuscode: 413, body: {'message': 'Request too large on tokens per minute (TPM): Limit 8000, Requested 14385'}"
                        )

                    async def __aexit__(self, *exc):
                        pass

                return StreamCtx()

        with patch("app.agent.runner.Agent", side_effect=FailingAgent):
            events = []
            async for ev in runner.run_turn(
                trip_id="test_trip",
                user=mock_user,
                session=mock_session,
                user_message="Recommend dinner",
            ):
                events.append(ev)

            error_events = [e for e in events if e.event == "error"]
            assert len(error_events) == 1
            err = error_events[0]
            assert err.code == "RATE_LIMIT_EXCEEDED"
            assert "Provider token rate limit exceeded" in err.message
