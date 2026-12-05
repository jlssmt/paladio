from __future__ import annotations

import logging

from app.application.trip_editing.schemas import ChangeWarning
from app.application.trip_editing.time_utils import (
    effective_transit_minutes,
    format_clock_minutes,
    parse_legacy_clock_minutes,
)
from app.domain.schemas.itinerary_document import DayPlan, ItineraryDocument, Stop
from app.services.transit_service import ensure_walking_legs_populated
from app.services.trip_reoptimization_service import TripReoptimizationService

logger = logging.getLogger(__name__)


def _is_pinned(stop: Stop, day_plan: DayPlan) -> bool:
    poi = stop.poi if isinstance(stop.poi, dict) else {}
    return bool(
        stop.is_locked
        or stop.is_fixed
        or poi.get("is_locked")
        or poi.get("is_fixed")
        or poi.get("locked")
        or stop.stop_id in (day_plan.locked_stops or [])
    )


class RecomputeService:
    """
    Recalculates times, legs, and sequences after an itinerary edit.
    Supports:
      - cascade: keeps order, refreshes transit legs & scheduled times.
      - reoptimize: calls C++ TSPTW optimizer via TripReoptimizationService, honoring locked stops.
    """

    @classmethod
    async def cascade_day(
        cls,
        doc: ItineraryDocument,
        day: int,
        destination_city: str,
    ) -> list[ChangeWarning]:
        """
        Refreshes transit legs and recalculates cumulative schedule times
        for a specific day without reordering stops.
        Honors pinned stop times and reports collisions with the running chain.
        """
        day_plan = None
        for d in doc.days:
            if d.day == day:
                day_plan = d
                break

        if not day_plan or not day_plan.itinerary.path:
            return []

        # 1. Determine day start time
        curr_time = None
        if day_plan.hotel_depot and day_plan.hotel_depot.get("start_time"):
            curr_time = parse_legacy_clock_minutes(day_plan.hotel_depot["start_time"])

        path = day_plan.itinerary.path
        total_time_mins = 0
        warnings: list[ChangeWarning] = []

        for i, stop in enumerate(path):
            dwell = stop.duration or 60

            # Pinned stops keep their exact start. Do not rewind the chain for
            # later flexible stops when a pinned commitment conflicts.
            pinned_start = None
            if _is_pinned(stop, day_plan):
                pinned_start = parse_legacy_clock_minutes(stop.scheduled_start)

            if pinned_start is not None:
                if i > 0 and curr_time is not None and pinned_start < curr_time:
                    stop_name = (stop.poi or {}).get("name") or "stop"
                    warnings.append(
                        ChangeWarning(
                            code="SCHEDULE_OVERLAP",
                            severity="warning",
                            message=(
                                f"'{stop_name}' is pinned at "
                                f"{format_clock_minutes(pinned_start)} but overlaps "
                                f"the preceding itinerary, which reaches "
                                f"{format_clock_minutes(curr_time)}."
                            ),
                            stop_id=stop.stop_id,
                            day=day_plan.day,
                        )
                    )
                stop.scheduled_end = format_clock_minutes(pinned_start + dwell)
                if curr_time is None:
                    curr_time = pinned_start + dwell
                else:
                    curr_time = max(curr_time, pinned_start + dwell)
            else:
                start = curr_time if curr_time is not None else 540
                stop.scheduled_start = format_clock_minutes(start)
                curr_time = start + dwell
                stop.scheduled_end = format_clock_minutes(curr_time)

            # Estimate / populate transit leg to next stop if not last
            if i < len(path) - 1:
                next_stop = path[i + 1]
                transit_mins = effective_transit_minutes(
                    next_stop.transit_from_previous
                )
                curr_time += transit_mins
                total_time_mins += transit_mins

            total_time_mins += dwell

        day_plan.itinerary.total_time = total_time_mins

        # 2. Enrich walkable legs through ensure_walking_legs_populated
        try:
            raw_dict = doc.to_dict()
            enriched = await ensure_walking_legs_populated(
                raw_dict, city=destination_city, target_day=day
            )
            # Re-read legs back into doc
            for d in enriched.get("days", []):
                if d.get("day") == day:
                    enriched_path = d.get("itinerary", {}).get("path", [])
                    for idx, p_item in enumerate(enriched_path):
                        if idx < len(day_plan.itinerary.path):
                            if "transit_from_previous" in p_item:
                                day_plan.itinerary.path[
                                    idx
                                ].transit_from_previous = p_item[
                                    "transit_from_previous"
                                ]
        except Exception as e:
            logger.warning(f"Could not refresh walking legs for Day {day}: {e}")

        return warnings

    @classmethod
    async def reoptimize_day(
        cls,
        doc: ItineraryDocument,
        day: int,
        destination_city: str,
        plan_mode: str = "estimated",
    ) -> None:
        """
        Re-sequences a day's stops using the C++20 TSPTW optimizer,
        strictly respecting locked stops and time windows.
        """
        raw_dict = doc.to_dict()
        reoptimized = await TripReoptimizationService.reoptimize_trip_itinerary(
            itinerary_data=raw_dict,
            destination_city=destination_city,
            plan_mode=plan_mode,
            target_day=day,
        )

        # Parse reoptimized data back into ItineraryDocument
        updated_doc, _ = ItineraryDocument.from_dict(reoptimized)
        for idx, d in enumerate(doc.days):
            if d.day == day:
                for up_d in updated_doc.days:
                    if up_d.day == day:
                        doc.days[idx] = up_d
                        break
                break

    @classmethod
    async def reoptimize_all_days(
        cls,
        doc: ItineraryDocument,
        destination_city: str,
        plan_mode: str = "estimated",
    ) -> None:
        """
        Re-optimizes all days in the itinerary.
        """
        raw_dict = doc.to_dict()
        reoptimized = await TripReoptimizationService.reoptimize_trip_itinerary(
            itinerary_data=raw_dict,
            destination_city=destination_city,
            plan_mode=plan_mode,
            target_day=None,
        )
        updated_doc, _ = ItineraryDocument.from_dict(reoptimized)
        doc.days = updated_doc.days
