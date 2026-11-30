from unittest.mock import AsyncMock, MagicMock

import pytest
from app.infrastructure.swarm.swarm_session_adapter import SwarmSessionAdapter


@pytest.mark.asyncio
async def test_swarm_session_maps_prompt_analyzer_event():
    mock_graph = AsyncMock()

    async def mock_astream(*args, **kwargs):
        yield {"prompt_analyzer": {"prompt_analysis": {"mandatory_pois": ["Louvre"]}}}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    events = []
    async for event in adapter.process_message("chat", {}, "hello", "thread-123"):
        events.append(event)

    event_names = [e["event"] for e in events]
    assert events[0]["event"] == "STARTING_INFERENCE"
    assert events[1]["event"] == "PARSING_TICKETS"
    assert "ANALYZING_PROMPT" in event_names
    assert "SCRAPING_DYNAMIC_DATA" in event_names
    assert events[-1]["event"] == "DONE"


@pytest.mark.asyncio
async def test_swarm_session_unanchored_trip_propagation():
    mock_graph = AsyncMock()
    captured_input = None

    async def mock_astream(input_data, *args, **kwargs):
        nonlocal captured_input
        captured_input = input_data
        yield {"check_missing": {}}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    data = {
        "origin_city": "Madrid",
        "destination_city": "Paris",
        "budget_usd": 2000.0,
        "currency": "EUR",
        "meals": [
            {"meal_type": "LUNCH", "start_time": "12:00", "end_time": "14:30"},
            {"meal_type": "DINNER", "start_time": "19:30", "end_time": "22:00"},
        ],
    }

    events = []
    async for event in adapter.process_message(
        "chat", data, "Visit Louvre and Eiffel Tower", "thread-test-1"
    ):
        events.append(event)

    assert captured_input is not None
    assert captured_input.get("booking_text") is None
    assert captured_input.get("booking_anchors") is None
    assert captured_input["manual_constraints"]["origin_city"] == "Madrid"
    assert captured_input["manual_constraints"]["destination_city"] == "Paris"
    assert captured_input["manual_constraints"]["budget_usd"] == 2000.0
    assert captured_input["manual_constraints"]["currency"] == "EUR"
    assert len(captured_input["manual_constraints"]["meals"]) == 2


@pytest.mark.asyncio
async def test_swarm_session_feedback_routes_8d_and_synthesizes_768d():
    import numpy as np

    mock_user_repo = AsyncMock()
    mock_user_repo.get_by_id = AsyncMock(return_value=None)
    mock_user_repo.get_embedding = AsyncMock(return_value=None)
    mock_user_repo.update_preferences = AsyncMock()
    mock_user_repo.save_embedding = AsyncMock()

    mock_ml_model = MagicMock()
    # update_user returns 8D tag weights
    mock_ml_model.update_user = MagicMock(
        return_value=np.array(
            [0.7, 0.6, 0.5, 0.4, 0.8, 0.3, 0.2, 0.9], dtype=np.float32
        )
    )

    adapter = SwarmSessionAdapter(
        graph=AsyncMock(),
        engine=MagicMock(),
        ml_model=mock_ml_model,
        ml_params=MagicMock(),
        user_repo=mock_user_repo,
        travel_data_provider=MagicMock(),
    )

    poi_data = {
        "name": "Prado Museum",
        "category": "museum",
        "description": "Art gallery",
    }
    feedback_data = {
        "poi": poi_data,
        "target_score": 90.0,
        "user_id": "test_user_42",
    }

    events = []
    async for event in adapter.process_message(
        "feedback", feedback_data, "", "thread-fb-1"
    ):
        events.append(event)

    assert len(events) == 1
    assert events[0]["event"] == "FEEDBACK_PROCESSED"

    # Verify update_preferences was called with tag_affinities
    assert mock_user_repo.update_preferences.called
    user_id_arg, pref_arg = mock_user_repo.update_preferences.call_args[0]
    assert user_id_arg == "test_user_42"
    assert "tag_affinities" in pref_arg
    assert len(pref_arg["tag_affinities"]) == 8

    # Verify save_embedding was called with a 768-dimensional synthesized vector
    assert mock_user_repo.save_embedding.called
    save_uid, save_emb = mock_user_repo.save_embedding.call_args[0]
    assert save_uid == "test_user_42"
    assert len(save_emb) == 768
    assert all(isinstance(x, float) for x in save_emb)


@pytest.mark.asyncio
async def test_swarm_session_emits_verification_and_guardrail_events():
    mock_graph = AsyncMock()

    async def mock_astream(*args, **kwargs):
        yield {"verify_constraints": {"verification_completed": True}}
        yield {"guardrails": {"guardrail_status": "PROCEED"}}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    events = []
    async for event in adapter.process_message("chat", {}, "trip to Rome", "thread-v1"):
        events.append(event)

    event_names = [e["event"] for e in events]
    assert "VERIFICATION_COMPLETED" in event_names
    assert "EVALUATING_GUARDRAILS" in event_names
    assert "GUARDRAILS_PASSED" in event_names


@pytest.mark.asyncio
async def test_swarm_session_emits_trip_overlap_warning():
    mock_graph = AsyncMock()

    interrupt_obj = MagicMock()
    interrupt_obj.value = {
        "type": "TRIP_OVERLAP_WARNING",
        "message": "Trip schedule overlap detected with existing trip.",
        "overlapping_trip": {
            "destination": "Barcelona",
            "start_date": "2026-10-10",
            "end_date": "2026-10-15",
        },
        "variant": "warning",
    }

    async def mock_astream(*args, **kwargs):
        yield {"__interrupt__": [interrupt_obj]}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    events = []
    async for event in adapter.process_message(
        "chat", {}, "trip to Paris", "thread-overlap"
    ):
        events.append(event)

    assert any(e["event"] == "TRIP_OVERLAP_WARNING" for e in events)
    overlap_ev = next(e for e in events if e["event"] == "TRIP_OVERLAP_WARNING")
    assert overlap_ev["status"] == "warning"
    assert overlap_ev["data"]["overlapping_trip"]["destination"] == "Barcelona"


@pytest.mark.asyncio
async def test_swarm_session_emits_guardrail_aborted():
    mock_graph = AsyncMock()

    async def mock_astream(*args, **kwargs):
        yield {
            "guardrails": {
                "guardrail_status": "ABORT",
                "guardrail_errors": ["Departure date cannot be in the past."],
            }
        }

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    events = []
    async for event in adapter.process_message(
        "chat", {}, "trip to Paris", "thread-abort"
    ):
        events.append(event)

    assert any(e["event"] == "GUARDRAILS_ABORTED" for e in events)
    abort_ev = next(e for e in events if e["event"] == "GUARDRAILS_ABORTED")
    assert abort_ev["status"] == "aborted"
    assert "Departure date cannot be in the past." in abort_ev["data"][0]


@pytest.mark.asyncio
async def test_swarm_session_custom_dates_mock_tickets():
    mock_graph = AsyncMock()
    captured_initial_state = {}

    async def mock_astream(*args, **kwargs):
        if args:
            captured_initial_state.update(args[0])
        yield {"ticket_parser": {"status": "ok"}}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    data = {
        "booking_text": "Flight outbound FCO to HND on 2026-11-10 10:00 arriving at 2026-11-10 18:00 (duration 480m). Flight return HND to FCO on 2026-11-20 14:00 arriving at 2026-11-20 22:00 (duration 480m). Hotel Tokyo Center booked in Tokyo from 2026-11-10 to 2026-11-20.",
        "manual_constraints": {
            "origin_city": "Rome",
            "destination_city": "Tokyo",
        },
    }

    events = []
    async for event in adapter.process_message(
        "chat", data, "trip to Tokyo", "thread-custom-dates"
    ):
        events.append(event)

    assert "booking_text" in captured_initial_state
    booking = captured_initial_state["booking_text"]
    assert "2026-11-10" in booking
    assert "2026-11-20" in booking
    assert captured_initial_state["manual_constraints"]["origin_city"] == "Rome"
    assert captured_initial_state["manual_constraints"]["destination_city"] == "Tokyo"


@pytest.mark.asyncio
async def test_swarm_session_resets_state_and_enforces_verification_on_each_run():
    mock_graph = AsyncMock()
    captured_initial_state = {}

    interrupt_obj = MagicMock()
    interrupt_obj.value = {
        "type": "VERIFICATION_REQUIRED",
        "message": "Review and verify extracted trip constraints.",
        "fields": [],
        "constraints": {},
    }

    async def mock_astream(input_data, *args, **kwargs):
        nonlocal captured_initial_state
        if isinstance(input_data, dict):
            captured_initial_state.update(input_data)
        # First yield the interrupt
        yield {"__interrupt__": [interrupt_obj]}

    mock_graph.astream = mock_astream

    adapter = SwarmSessionAdapter(
        graph=mock_graph,
        engine=MagicMock(),
        ml_model=MagicMock(),
        ml_params=MagicMock(),
        user_repo=MagicMock(),
        travel_data_provider=MagicMock(),
    )

    data = {
        "test_mode": True,
        "origin_city": "Madrid",
        "destination_city": "Paris",
    }

    events = []
    async for event in adapter.process_message(
        "chat", data, "Visit Paris", "thread-reset-verif"
    ):
        events.append(event)

    # Initial state must explicitly reset verification_completed and guardrail_status
    assert captured_initial_state.get("verification_completed") is False
    assert captured_initial_state.get("guardrail_status") is None
    assert captured_initial_state.get("validated_itinerary") is None

    # Must emit VERIFICATION_REQUIRED and pause (guardrails must not have executed yet)
    event_names = [e["event"] for e in events]
    assert "VERIFICATION_REQUIRED" in event_names
    assert "CLARIFICATION_NEEDED" not in event_names
    assert "EVALUATING_GUARDRAILS" not in event_names
