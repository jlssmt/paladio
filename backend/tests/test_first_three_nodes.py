from datetime import date, timedelta
import pytest
from app.schemas.itinerary import TravelConstraints
from app.swarm.agents.ticket_parser import ticket_parser_node
from app.swarm.nodes.constraint_builder import assemble_constraints_node
from app.swarm.nodes.verify_constraints import verify_constraints_node
from app.swarm.nodes.guardrails import guardrails_node
from app.swarm.state import SwarmState
from langgraph.graph import END, START, StateGraph


@pytest.mark.asyncio
async def test_post_parser_nodes_pipeline(monkeypatch):
    """
    Test the post-parser pipeline:
      1. ticket_parser: parses raw booking text into BookingAnchors
      2. assemble_constraints: deterministically derives cities, dates, budget, meals
      3. verify_constraints: human-in-the-loop review and validation
      4. guardrails: evaluates hard logic rules and schedule overlap
    """

    async def _no_overlap(*args, **kwargs):
        return None

    monkeypatch.setattr(
        "app.swarm.nodes.guardrails._find_overlapping_trip", _no_overlap
    )
    start_dt = date.today() + timedelta(days=10)
    end_dt = date.today() + timedelta(days=15)
    start_str = start_dt.isoformat()
    end_str = end_dt.isoformat()

    raw_booking_text = (
        f"Flight AF007 from JFK to CDG departing {start_str} 10:00. "
        f"Flight AF008 return from CDG to JFK departing {end_str} 14:00. "
        f"Hotel Plaza Athenee booked in Paris from {start_str} to {end_str}."
    )

    state: SwarmState = {
        "booking_text": raw_booking_text,
        "booking_anchors": None,
        "manual_constraints": {
            "test_mode": True,
            "budget": 3000.0,
            "currency": "USD",
            "meals": [
                {"meal_type": "LUNCH", "start_time": "12:30", "end_time": "14:30"},
                {"meal_type": "DINNER", "start_time": "20:00", "end_time": "22:30"},
            ],
        },
        "messages": [],
        "validated_itinerary": None,
        "error_count": 0,
        "final_itinerary": None,
        "test_data": None,
        "daily_pois_data": None,
        "outbound_flight": None,
        "return_flight": None,
        "guardrail_status": None,
        "guardrail_errors": None,
    }

    # Node 1: Ticket Parser
    ticket_output = await ticket_parser_node(state)
    assert ticket_output.get("booking_anchors") is not None
    state["booking_anchors"] = ticket_output["booking_anchors"]

    # Node 2: Assemble Constraints
    assemble_output = await assemble_constraints_node(state)
    assert assemble_output.get("validated_itinerary") is not None
    state["validated_itinerary"] = assemble_output["validated_itinerary"]

    # Node 3: Verify Constraints (raises GraphInterrupt for normal Human-In-The-Loop review)
    from langgraph.errors import GraphInterrupt

    with pytest.raises((GraphInterrupt, RuntimeError)):
        await verify_constraints_node(state)

    # Ensure verification_completed alone does NOT bypass confirmation (human review is always mandatory)
    state_with_old_verif = dict(state)
    state_with_old_verif["verification_completed"] = True
    with pytest.raises((GraphInterrupt, RuntimeError)):
        await verify_constraints_node(state_with_old_verif)

    # Only when auto_verify is explicitly True for headless test harnesses, it proceeds
    state["auto_verify"] = True
    verify_output = await verify_constraints_node(state)
    assert verify_output.get("verification_completed") is True
    assert verify_output.get("validated_itinerary") is not None
    state["validated_itinerary"] = verify_output["validated_itinerary"]

    # Node 4: Guardrails Node
    guardrail_output = await guardrails_node(state)
    assert guardrail_output.get("guardrail_status") == "PROCEED"
    assert guardrail_output.get("guardrail_errors") == []

    # Verify the produced constraints object
    raw_constraints = state["validated_itinerary"]
    constraints = TravelConstraints(**raw_constraints)

    assert constraints.destination_city == "Paris"
    assert constraints.origin_city == "New York"
    assert constraints.start_date == start_dt
    assert constraints.end_date == end_dt
    assert constraints.budget == 3000.0
    assert len(constraints.meals) == 2


@pytest.mark.asyncio
async def test_guardrails_hard_errors():
    """Verify that hard guardrail violations result in ABORT status."""
    future_start = date.today() + timedelta(days=10)
    future_end = date.today() + timedelta(days=15)
    base_constraints = {
        "destination_city": "Paris",
        "origin_city": "New York",
        "start_date": future_start.isoformat(),
        "end_date": future_end.isoformat(),
        "budget": 1500.0,
        "currency": "USD",
        "meals": [
            {"meal_type": "LUNCH", "start_time": "12:00", "end_time": "14:00"},
            {"meal_type": "DINNER", "start_time": "20:00", "end_time": "22:00"},
        ],
    }

    # 1. Past departure date
    past_date = (date.today() - timedelta(days=5)).isoformat()
    past_state: SwarmState = {
        "validated_itinerary": {**base_constraints, "start_date": past_date},
    }
    res_past = await guardrails_node(past_state)
    assert res_past["guardrail_status"] == "ABORT"
    assert any("past" in err for err in res_past["guardrail_errors"])

    # 2. Return before departure
    inverted_state: SwarmState = {
        "validated_itinerary": {
            **base_constraints,
            "start_date": future_end.isoformat(),
            "end_date": future_start.isoformat(),
        },
    }
    res_inv = await guardrails_node(inverted_state)
    assert res_inv["guardrail_status"] == "ABORT"
    assert any("before departure" in err for err in res_inv["guardrail_errors"])

    # 3. Origin city == Destination city
    same_city_state: SwarmState = {
        "validated_itinerary": {
            **base_constraints,
            "origin_city": "Paris",
            "destination_city": "Paris",
        },
    }
    res_same = await guardrails_node(same_city_state)
    assert res_same["guardrail_status"] == "ABORT"
    assert any("same as destination" in err for err in res_same["guardrail_errors"])

    # 4. Duration > 30 days
    long_state: SwarmState = {
        "validated_itinerary": {
            **base_constraints,
            "start_date": future_start.isoformat(),
            "end_date": (future_start + timedelta(days=35)).isoformat(),
        },
    }
    res_long = await guardrails_node(long_state)
    assert res_long["guardrail_status"] == "ABORT"
    assert any(
        "exceeds maximum limit of 30 days" in err
        for err in res_long["guardrail_errors"]
    )


@pytest.mark.asyncio
async def test_subgraph_execution(monkeypatch):
    """
    Test compiling and running the post-parser subgraph as a LangGraph StateGraph:
    Flow: START -> ticket_parser -> assemble_constraints -> verify_constraints -> guardrails -> END
    """

    async def _no_overlap(*args, **kwargs):
        return None

    monkeypatch.setattr(
        "app.swarm.nodes.guardrails._find_overlapping_trip", _no_overlap
    )
    subgraph = StateGraph(SwarmState)
    subgraph.add_node("ticket_parser", ticket_parser_node)
    subgraph.add_node("assemble_constraints", assemble_constraints_node)
    subgraph.add_node("verify_constraints", verify_constraints_node)
    subgraph.add_node("guardrails", guardrails_node)

    subgraph.add_edge(START, "ticket_parser")
    subgraph.add_edge("ticket_parser", "assemble_constraints")
    subgraph.add_edge("assemble_constraints", "verify_constraints")
    subgraph.add_edge("verify_constraints", "guardrails")
    subgraph.add_edge("guardrails", END)

    compiled = subgraph.compile()

    future_start = (date.today() + timedelta(days=10)).isoformat()
    future_end = (date.today() + timedelta(days=15)).isoformat()
    state = {
        "booking_text": f"Flight from MAD to FCO on {future_start}. Return {future_end}. Hotel Hassler in Rome.",
        "manual_constraints": {
            "test_mode": True,
            "budget": 2000.0,
            "currency": "USD",
            "meals": [
                {"meal_type": "LUNCH", "start_time": "12:00", "end_time": "14:00"},
                {"meal_type": "DINNER", "start_time": "19:30", "end_time": "22:00"},
            ],
        },
        "messages": [],
        "auto_verify": True,
    }

    result = await compiled.ainvoke(state)

    assert "validated_itinerary" in result
    assert result.get("guardrail_status") == "PROCEED"
    constraints = TravelConstraints(**result["validated_itinerary"])

    assert constraints.destination_city == "Rome"
    assert constraints.origin_city == "Madrid"
    assert constraints.budget == 2000.0
    assert len(constraints.meals) == 2
