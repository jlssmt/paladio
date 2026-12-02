"""Regression test: trip-agent tool calls must not overlap on the shared session."""

import asyncio
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pydantic_ai import Agent
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

from app.agent.runner import TripAgentRunner


@pytest.mark.asyncio
async def test_runner_executes_tool_calls_sequentially():
    """Some providers return several tool calls despite parallel_tool_calls=False.

    All trip-agent tools share one AsyncSession, so overlapping calls raise
    "This session is provisioning a new connection".
    """
    state = {"active": 0, "max_active": 0, "requests": 0}

    async def probe(name: str) -> str:
        state["active"] += 1
        state["max_active"] = max(state["max_active"], state["active"])
        await asyncio.sleep(0.05)
        state["active"] -= 1
        return name

    async def probe_one() -> str:
        return await probe("one")

    async def probe_two() -> str:
        return await probe("two")

    async def stream(messages: list[Any], info: AgentInfo):
        state["requests"] += 1
        if state["requests"] == 1:
            yield {
                0: DeltaToolCall(name="probe_one", json_args="{}"),
                1: DeltaToolCall(name="probe_two", json_args="{}"),
            }
        else:
            yield "done"

    class TwoToolAgent(Agent):
        def __init__(self, **kwargs: Any) -> None:
            kwargs["model"] = FunctionModel(stream_function=stream)
            kwargs.pop("toolsets", None)
            super().__init__(**kwargs)
            self.tool_plain(probe_one)
            self.tool_plain(probe_two)

    runner = TripAgentRunner()
    runner.model = MagicMock()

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

    mock_session = AsyncMock()
    requester_result = MagicMock()
    requester_result.scalars.return_value.first.return_value = None
    mock_session.execute.return_value = requester_result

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
        patch("app.agent.runner.Agent", side_effect=TwoToolAgent),
    ):
        events = [
            ev
            async for ev in runner.run_turn(
                trip_id="test_trip",
                user=mock_user,
                session=mock_session,
                user_message="Hello",
            )
        ]

    assert state["requests"] == 2
    assert state["max_active"] == 1
    assert events[-1].event == "turn_done"
    assert events[-1].final_text == "done"
