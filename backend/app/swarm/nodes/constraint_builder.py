import logging
from datetime import date, datetime, time
from typing import Any

from app.schemas.itinerary import (
    BookingAnchors,
    MealRequirement,
    NodeConstraint,
    TravelConstraints,
)
from app.schemas.user import PacePreference
from app.services.airport_service import get_airport_service
from app.services.settings_service import SettingsService
from app.swarm.state import SwarmState

logger = logging.getLogger(__name__)


def _add_minutes(start: time, minutes: int) -> time:
    """Add duration minutes to a clock time without overflowing past 23:59."""
    total_mins = min(
        23 * 60 + 59, max(0, start.hour * 60 + start.minute + int(minutes))
    )
    return time(total_mins // 60, total_mins % 60)


def _parse_date(val: Any) -> date | None:
    if val is None:
        return None
    if isinstance(val, date):
        return val
    if isinstance(val, str):
        try:
            clean_str = val.replace("Z", "+00:00")
            if "T" in clean_str or " " in clean_str:
                return datetime.fromisoformat(clean_str).date()
            return date.fromisoformat(clean_str)
        except Exception:
            return None
    return None


async def assemble_constraints_node(state: SwarmState) -> dict:
    """
    Deterministic constraint builder node replacing the LLM validator.

    Sourcing strategy:
    - Tickets (booking_anchors):
        - Destination City: strictly the hotel city (hotel.city)
        - Origin City: outbound flight origin (get_city_from_iata)
        - Calendar Dates & Duration: flight departures and hotel check-in/check-out
        - Booking Anchors: outbound_flight, return_flight, hotel
    - Manual user input (manual_constraints):
        - Strict financial budget ($ USD)
        - Meal requirements (lunch/dinner windows)
        - Specific POI nodes (optional)
    """
    logger.info("--- [PHASE: CONSTRAINTS] Assembling constraints deterministically ---")

    engine_cfg = await SettingsService.get_domain_settings_safe("engine")
    meal_windows = engine_cfg.get("meal_windows") or {}
    manual = state.get("manual_constraints") or {}

    # 1. Parse booking anchors from tickets
    raw_anchors = state.get("booking_anchors")
    booking: BookingAnchors | None = None
    if isinstance(raw_anchors, dict):
        try:
            booking = BookingAnchors(**raw_anchors)
        except Exception as e:
            logger.warning(f"Could not parse booking anchors dict: {e}")
    elif isinstance(raw_anchors, BookingAnchors):
        booking = raw_anchors

    origin_city = "Unknown"
    destination_city = "Unknown"
    start_date: date | None = None
    end_date: date | None = None

    # Derive from tickets if present
    if booking:
        # Destination city: primary source is hotel location, with fallback to flight destination
        if booking.hotel and booking.hotel.city:
            destination_city = booking.hotel.city
        elif booking.outbound_flight and booking.outbound_flight.destination_iata:
            d_city = get_airport_service().get_city_from_iata(
                booking.outbound_flight.destination_iata
            )
            if d_city and d_city != "Unknown":
                destination_city = d_city

        # Origin city from outbound flight origin IATA
        if booking.outbound_flight and booking.outbound_flight.origin_iata:
            o_city = get_airport_service().get_city_from_iata(
                booking.outbound_flight.origin_iata
            )
            if o_city and o_city != "Unknown":
                origin_city = o_city

        # Dates from outbound flight departure
        if booking.outbound_flight and booking.outbound_flight.departure_time:
            start_date = _parse_date(booking.outbound_flight.departure_time)

        # Dates from return flight departure
        if booking.return_flight and booking.return_flight.departure_time:
            end_date = _parse_date(booking.return_flight.departure_time)

        # Fallback dates from hotel check-in / check-out
        if booking.hotel:
            if not start_date and booking.hotel.check_in_date:
                start_date = _parse_date(booking.hotel.check_in_date)
            if not end_date and booking.hotel.check_out_date:
                end_date = _parse_date(booking.hotel.check_out_date)

    # 2. Integrate manual constraints (budget and meals are always entered manually)
    raw_budget = manual.get("budget_usd", 0.0)
    try:
        budget_usd = float(raw_budget)
    except (ValueError, TypeError):
        budget_usd = 0.0

    raw_meals = manual.get("meals") or []
    meals: list[MealRequirement] = []
    if isinstance(raw_meals, list):
        for m in raw_meals:
            if isinstance(m, dict):
                m_dict = dict(m)
                if "type" in m_dict and "meal_type" not in m_dict:
                    m_dict["meal_type"] = m_dict.pop("type")
                try:
                    meals.append(MealRequirement(**m_dict))
                except Exception as e:
                    logger.warning(f"Could not parse meal requirement: {e}")
            elif isinstance(m, MealRequirement):
                meals.append(m)
            elif isinstance(m, str):
                m_str = m.strip().upper()
                if "BREAKFAST" in m_str:
                    b_start = time(8, 0)
                    meals.append(
                        MealRequirement(
                            meal_type="BREAKFAST",
                            start_time=b_start,
                            end_time=_add_minutes(
                                b_start, int(meal_windows.get("breakfast", 45))
                            ),
                        )
                    )
                elif "LUNCH" in m_str:
                    l_start = time(12, 0)
                    meals.append(
                        MealRequirement(
                            meal_type="LUNCH",
                            start_time=l_start,
                            end_time=_add_minutes(
                                l_start, int(meal_windows.get("lunch", 60))
                            ),
                        )
                    )
                elif "DINNER" in m_str:
                    d_start = time(19, 30)
                    meals.append(
                        MealRequirement(
                            meal_type="DINNER",
                            start_time=d_start,
                            end_time=_add_minutes(
                                d_start, int(meal_windows.get("dinner", 75))
                            ),
                        )
                    )

    raw_nodes = manual.get("nodes") or []
    nodes: list[NodeConstraint] = []
    if isinstance(raw_nodes, list):
        for n in raw_nodes:
            if isinstance(n, dict):
                try:
                    nodes.append(NodeConstraint(**n))
                except Exception:
                    pass
            elif isinstance(n, NodeConstraint):
                nodes.append(n)

    # If manual constraints specify overrides for cities or dates, respect them
    if manual.get("origin_city") and manual["origin_city"] != "Unknown":
        origin_city = manual["origin_city"]
    if manual.get("destination_city") and manual["destination_city"] != "Unknown":
        destination_city = manual["destination_city"]
    if manual.get("start_date"):
        parsed_s = _parse_date(manual["start_date"])
        if parsed_s:
            start_date = parsed_s
    if manual.get("end_date"):
        parsed_e = _parse_date(manual["end_date"])
        if parsed_e:
            end_date = parsed_e

    # Log warning if hotel city contradicts destination city
    if (
        destination_city
        and destination_city != "Unknown"
        and booking
        and booking.hotel
        and booking.hotel.city
    ):
        if booking.hotel.city.strip().lower() != destination_city.strip().lower():
            logger.warning(
                f"Booking anchor hotel city '{booking.hotel.city}' mismatches destination '{destination_city}'."
            )

    prompt = manual.get("prompt") or state.get("prompt")
    if not prompt:
        messages = state.get("messages") or []
        for msg in messages:
            content = getattr(msg, "content", None) or (
                msg.get("content") if isinstance(msg, dict) else None
            )
            if content and isinstance(content, str) and content.strip():
                prompt = content.strip()
                break

    plan_mode = manual.get("plan_mode")
    if not plan_mode:
        plan_mode = "estimated" if state.get("test_mode") else "real"

    prompt_pace: str | None = None
    if prompt:
        from app.engine.nlp.intent_extractor import (
            _BALANCED_PACE_RE,
            _INTENSE_PACE_RE,
            _LEISURELY_PACE_RE,
            _OFFBEAT_PREF_RE,
        )

        if _LEISURELY_PACE_RE.search(prompt):
            prompt_pace = PacePreference.LEISURELY.value
        elif _INTENSE_PACE_RE.search(prompt):
            prompt_pace = PacePreference.INTENSE.value
        elif _BALANCED_PACE_RE.search(prompt):
            prompt_pace = PacePreference.BALANCED.value
        prefers_offbeat = bool(
            manual.get("prefers_offbeat") or _OFFBEAT_PREF_RE.search(prompt)
        )
    else:
        prefers_offbeat = bool(manual.get("prefers_offbeat"))

    raw_pace = (
        manual.get("pace")
        or prompt_pace
        or engine_cfg.get("pacing_tempo", PacePreference.BALANCED.value)
    )
    try:
        pace = (
            raw_pace
            if isinstance(raw_pace, PacePreference)
            else PacePreference(str(raw_pace).lower())
        )
    except ValueError:
        pace = PacePreference.BALANCED

    constraints = TravelConstraints(
        origin_city=origin_city,
        destination_city=destination_city,
        budget_usd=budget_usd,
        currency=manual.get("currency"),
        pace=pace,
        start_date=start_date,
        end_date=end_date,
        booking_anchors=booking,
        meals=meals,
        nodes=nodes,
        prompt=prompt,
        plan_mode=plan_mode,
        trip_id=state.get("trip_id"),
        participants=state.get("participants"),
        taste_profile=state.get("taste_profile"),
        prefers_offbeat=prefers_offbeat,
    )

    logger.info(
        f"--- [PHASE: CONSTRAINTS] Assembled: Origin='{origin_city}', Destination='{destination_city}', "
        f"Dates={start_date} to {end_date}, Budget={budget_usd} {constraints.budget_currency}, Meals={len(meals)} ---"
    )

    booking_dict = (
        booking.model_dump(mode="json")
        if (booking and hasattr(booking, "model_dump"))
        else (booking if isinstance(booking, dict) else None)
    )
    return {
        "validated_itinerary": constraints.model_dump(mode="json"),
        "booking_anchors": booking_dict,
    }
