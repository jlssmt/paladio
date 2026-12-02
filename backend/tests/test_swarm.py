from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from app.schemas.itinerary import (
    BookingAnchors,
    FlightSegment,
    HotelAnchor,
)
from app.swarm.graph import graph
from langchain_core.messages import HumanMessage


@pytest.mark.asyncio
async def test_reactive_planning_generates_itinerary():
    """
    Test end-to-end swarm execution:
    - Tickets provide booking anchors (origin, hotel destination, dates).
    - Manual constraints provide strict budget and meal windows.
    - Human prompt is introduced in rag_node.
    - No validator LLM agent needed.
    """
    config = {
        "configurable": {
            "thread_id": "test_2",
            "user_id": "test_isolated_user_1",
            "engine": MagicMock(),
            "travel_data_provider": MagicMock(),
        }
    }

    today = datetime.now(timezone.utc).date()
    start_dt = today + timedelta(days=10)
    end_dt = today + timedelta(days=14)
    start_str = start_dt.strftime("%Y-%m-%d")
    end_str = end_dt.strftime("%Y-%m-%d")

    booking = BookingAnchors(
        outbound_flight=FlightSegment(
            origin_iata="JFK",
            destination_iata="CDG",
            departure_time=f"{start_str} 10:00",
            flight_duration_minutes=420,
        ),
        return_flight=FlightSegment(
            origin_iata="CDG",
            destination_iata="JFK",
            departure_time=f"{end_str} 14:00",
            flight_duration_minutes=480,
        ),
        hotel=HotelAnchor(
            name="Paris Luxury Hotel",
            city="Paris",
            check_in_date=start_str,
            check_out_date=end_str,
        ),
    )

    state = {
        "booking_anchors": booking.model_dump(mode="json"),
        "manual_constraints": {
            "budget": 1500.0,
            "currency": "USD",
            "meals": [
                {"meal_type": "LUNCH", "start_time": "12:00", "end_time": "14:00"},
                {"meal_type": "DINNER", "start_time": "19:30", "end_time": "22:00"},
            ],
        },
        # Human prompt is passed in messages and only introduced in rag_node
        "messages": [
            HumanMessage(content="I want to visit the Louvre and Eiffel Tower")
        ],
        "auto_verify": True,
    }

    with (
        patch(
            "app.swarm.graph.FetchTravelContextUseCase.execute",
            new_callable=AsyncMock,
            return_value={"daily_pois_data": [[]]},
        ),
        patch(
            "app.swarm.graph.OptimizeDailyItineraryUseCase.execute",
            new_callable=AsyncMock,
            return_value={
                "days": [
                    {"day": 1, "itinerary": {"path": [{"poi": {"name": "Base Hotel"}}]}}
                ]
            },
        ),
    ):
        result = await graph.ainvoke(state, config)

    # Assert
    assert result.get("prompt_analysis") is not None
    assert result.get("validated_itinerary") is not None
    assert result["validated_itinerary"]["destination_city"] == "Paris"
    assert result["validated_itinerary"]["origin_city"] == "New York"
    assert result["validated_itinerary"]["budget"] == 1500.0
    assert len(result["validated_itinerary"]["meals"]) == 2
    assert result.get("final_itinerary") is not None
