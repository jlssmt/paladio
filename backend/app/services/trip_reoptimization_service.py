from __future__ import annotations

import asyncio
import copy
import logging
import re
from typing import Any

import numpy as np
from app.domain.entities.poi import Poi, PoiLocation
from app.infrastructure.engine.struct_mapper import flatten_transit_matrix
from app.services.routing_service import RoutingService
from app.services.transit_service import ensure_walking_legs_populated

logger = logging.getLogger(__name__)

try:
    import paladio_core
except ImportError:
    paladio_core = None


def _format_time_hh_mm(mins: float) -> str:
    mins_total = int(round(float(mins)))
    h = (mins_total // 60) % 24
    m = mins_total % 60
    return f"{h:02d}:{m:02d}"


def _parse_time_to_minutes(value: Any) -> int | None:
    if type(value) is int:
        return value if 0 <= value < 1440 else None
    if isinstance(value, str):
        match = re.fullmatch(r"([0-9]{1,2}):([0-9]{2})(?::00)?", value.strip())
        if match:
            hours, minutes = map(int, match.groups())
            if hours < 24 and minutes < 60:
                return hours * 60 + minutes
    return None


def _is_explicitly_locked(item: dict[str, Any]) -> bool:
    return (
        item.get("is_locked") is True
        or item.get("locked") is True
        or (item.get("poi") or {}).get("locked") is True
    )


class TripReoptimizationService:
    """
    Agency-grade trip route re-optimization service powered by C++20 paladio_core.
    Takes user-edited or newly dragged POIs across trip days, computes live transit
    matrices, and invokes the deterministic TSPTW engine to recalculate optimal
    sequences and schedules.
    """

    @classmethod
    async def reoptimize_trip_itinerary(
        cls,
        itinerary_data: dict[str, Any],
        destination_city: str,
        plan_mode: str = "estimated",
        target_day: int | None = None,
    ) -> dict[str, Any]:
        if not isinstance(itinerary_data, dict):
            raise ValueError("itinerary_data must be a dictionary")

        if not destination_city:
            raise ValueError("destination_city must be specified for re-optimization")

        itinerary = copy.deepcopy(itinerary_data)
        days = itinerary.get("days", [])
        if not isinstance(days, list) or not days:
            return itinerary

        city = destination_city.strip()

        for d_idx, day_obj in enumerate(days):
            if not isinstance(day_obj, dict):
                continue
            day_num = int(day_obj.get("day") or (d_idx + 1))
            if target_day is not None and day_num != target_day:
                continue
            day_itin = day_obj.get("itinerary", {})
            if not isinstance(day_itin, dict):
                continue
            path = day_itin.get("path", [])
            if not isinstance(path, list):
                continue
            if len(path) < 2:
                # 0 or 1 POI does not require TSPTW combinatorial re-ordering
                if len(path) == 1:
                    stop = path[0]
                    first_poi = stop.get("poi") or {}
                    dur = int(first_poi.get("duration_mins") or 60)
                    start_mins = None
                    if _is_explicitly_locked(stop):
                        start_mins = _parse_time_to_minutes(stop.get("scheduled_start"))
                    if start_mins is None:
                        start_mins = 540  # 09:00 default
                        stop["scheduled_start"] = _format_time_hh_mm(start_mins)
                    stop["scheduled_end"] = _format_time_hh_mm(start_mins + dur)
                continue

            # If this day has an explicit departure flight and an airport is in intermediate stops,
            # the airport MUST be the terminal end_stop (the traveller leaves the city, not returns to hotel)
            flight_dict = (
                day_obj.get("outbound_flight") or day_obj.get("flight_info") or {}
            )
            is_dep_flight = flight_dict.get("direction") == "departure"
            if (
                is_dep_flight
                and len(path) > 1
                and str((path[0].get("poi") or {}).get("category", "")).upper()
                != "AIRPORT"
            ):
                airport_idx = next(
                    (
                        idx
                        for idx, it in enumerate(path[1:], start=1)
                        if str((it.get("poi") or {}).get("category", "")).upper()
                        == "AIRPORT"
                        or "airport"
                        in str((it.get("poi") or {}).get("name", "")).lower()
                    ),
                    None,
                )
                if airport_idx is not None and airport_idx != len(path) - 1:
                    ap_item = path.pop(airport_idx)
                    # Replace a flexible accommodation depot with the departure airport
                    last_p = path[-1].get("poi") or {}
                    if (
                        str(last_p.get("category", "")).upper() == "HOTEL"
                        or "hotel" in str(last_p.get("name", "")).lower()
                    ) and not _is_explicitly_locked(path[-1]):
                        path[-1] = ap_item
                    else:
                        path.append(ap_item)

            # Sanitize path to deduplicate consecutive identical stops and redundant un-locked depot stops
            sanitized_path: list[dict[str, Any]] = []
            if len(path) > 2:
                start_stop = path[0]
                end_stop = path[-1]
                mid_stops = path[1:-1]

                start_p = start_stop.get("poi") or {}
                start_name = str(start_p.get("name") or "").strip().lower()
                start_id = str(start_p.get("id") or "").strip()
                cat_0 = str(start_p.get("category") or "").upper()
                is_airport_start = (
                    cat_0 in ("AIRPORT", "FLIGHT") or "airport" in start_name
                )

                end_p = end_stop.get("poi") or {}
                end_name = str(end_p.get("name") or "").strip().lower()
                end_id = str(end_p.get("id") or "").strip()
                cat_end = str(end_p.get("category") or "").upper()
                is_hotel_end = cat_end == "HOTEL" or "hotel" in end_name

                cleaned_mid: list[dict[str, Any]] = []
                prev_name = start_name
                prev_id = start_id

                for item in mid_stops:
                    raw_p = item.get("poi") or {}
                    p_name = str(raw_p.get("name") or "").strip().lower()
                    p_id = str(raw_p.get("id") or "").strip()
                    is_locked = _is_explicitly_locked(item)

                    # Consecutive identical stops are redundant artifacts unless explicitly locked
                    if not is_locked and (
                        (p_id and p_id == prev_id) or (p_name and p_name == prev_name)
                    ):
                        continue

                    # Un-locked duplicate copies of the accommodation depot are redundant
                    if not is_locked and (
                        (
                            p_id
                            and (p_id == start_id or (is_hotel_end and p_id == end_id))
                        )
                        or (
                            p_name
                            and (
                                p_name == start_name
                                or (
                                    is_hotel_end
                                    and (
                                        p_name == end_name or "hotel (start)" in p_name
                                    )
                                )
                            )
                        )
                    ):
                        continue

                    cleaned_mid.append(item)
                    prev_name = p_name
                    prev_id = p_id

                # If the day begins with an airport arrival and concludes with a hotel depot,
                # drop any redundant morning Hotel (Start) depot appearing immediately after the airport
                if is_airport_start and is_hotel_end and cleaned_mid:
                    fm_p = cleaned_mid[0].get("poi") or {}
                    fm_name = str(fm_p.get("name") or "").lower()
                    fm_cat = str(fm_p.get("category") or "").upper()
                    fm_locked = _is_explicitly_locked(cleaned_mid[0])
                    if not fm_locked and (fm_cat == "HOTEL" or "hotel" in fm_name):
                        cleaned_mid.pop(0)

                sanitized_path = [start_stop] + cleaned_mid + [end_stop]
            else:
                sanitized_path = path

            path = sanitized_path

            # Determine day start time
            first_item = path[0]
            day_start_mins = _parse_time_to_minutes(first_item.get("scheduled_start"))
            if day_start_mins is None:
                day_start_mins = 540

            # Build domain POI list from path items
            poi_entities: list[Poi] = []
            poi_indices_map: list[dict[str, Any]] = []

            for idx, item in enumerate(path):
                raw_p = item.get("poi") or {}
                loc = raw_p.get("location") or {}
                lat = float(loc.get("latitude", raw_p.get("lat", 0.0)) or 0.0)
                lon = float(loc.get("longitude", raw_p.get("lon", 0.0)) or 0.0)
                cat = (raw_p.get("category") or "ATTRACTION").upper()
                is_hotel = cat == "HOTEL" or "hotel" in raw_p.get("name", "").lower()

                dur = 1 if is_hotel else max(15, int(raw_p.get("duration_mins") or 60))
                cost = 0.0 if is_hotel else float(raw_p.get("cost_eur", 0.0) or 0.0)
                open_times = raw_p.get("open_time_mins_by_day") or (
                    [0] * 7 if is_hotel else [480] * 7
                )
                close_times = raw_p.get("close_time_mins_by_day") or (
                    [1440] * 7 if is_hotel else [1320] * 7
                )

                poi_entity = Poi(
                    id=str(raw_p.get("id") or f"poi_{d_idx}_{idx}"),
                    name=raw_p.get("name", f"Waypoint {idx + 1}"),
                    city=city,
                    category="HOTEL"
                    if is_hotel
                    else raw_p.get("category", "attraction"),
                    location=PoiLocation(latitude=lat, longitude=lon),
                    open_time_mins_by_day=open_times
                    if len(open_times) == 7
                    else [480] * 7,
                    close_time_mins_by_day=close_times
                    if len(close_times) == 7
                    else [1320] * 7,
                    duration_mins=dur,
                    cost_eur=cost,
                )
                poi_entities.append(poi_entity)
                poi_indices_map.append(item)

            n_pois = len(poi_entities)
            if n_pois <= 1:
                continue

            def is_anchor(idx: int) -> bool:
                raw_item = poi_indices_map[idx]
                raw_p = raw_item.get("poi") or {}
                # Explicit user lock overrides category defaults
                if _is_explicitly_locked(raw_item):
                    return True
                if raw_item.get("locked") is False or raw_p.get("locked") is False:
                    return False

                # Start and end depot of the day are anchors by default
                if idx == 0 or idx == n_pois - 1:
                    return True

                p = poi_entities[idx]
                cat = (p.category or "").upper()
                name = (p.name or "").lower()
                # Intermediate airports / flights are anchors by default
                return cat in ("AIRPORT", "FLIGHT") or "airport" in name

            # Fetch live transit matrix between all POIs in the day
            matrix_pois = [
                {
                    "name": p.name,
                    "location": {
                        "latitude": p.location.latitude,
                        "longitude": p.location.longitude,
                    },
                }
                for p in poi_entities
            ]
            transit_matrix = await RoutingService.get_transit_matrix(
                pois=matrix_pois,
                city_name=city,
                plan_mode=plan_mode,
            )

            if not paladio_core or not hasattr(paladio_core, "solve_tsp_tour"):
                raise RuntimeError(
                    "paladio_core C++ engine is required for tour re-optimization"
                )

            durations, _ = flatten_transit_matrix(transit_matrix)

            # Build TSPTW arrays: dwell times, window starts, and window ends
            dwell_times = np.zeros(n_pois, dtype=np.int32)
            window_starts = np.zeros(n_pois, dtype=np.int32)
            window_ends = np.zeros(n_pois, dtype=np.int32)
            exact_starts: dict[int, int] = {}
            day_end_mins = 1440
            anchor_tolerance = 15

            for i in range(n_pois):
                raw_item = poi_indices_map[i]
                raw_p = raw_item.get("poi") or {}
                p_cat = str(raw_p.get("category") or "").upper()
                p_name = str(raw_p.get("name") or "").lower()
                is_anchor_node = p_cat in ("HOTEL", "AIRPORT", "FLIGHT") or any(
                    k in p_name for k in ("hotel", "airport")
                )

                if is_anchor_node:
                    dwell = (
                        int(raw_p.get("duration_mins") or 0)
                        if (i == 0 or i == n_pois - 1)
                        else int(raw_p.get("duration_mins") or 30)
                    )
                else:
                    dwell = max(15, int(raw_p.get("duration_mins") or 60))
                dwell_times[i] = dwell

                target_time = _parse_time_to_minutes(raw_item.get("scheduled_start"))
                if _is_explicitly_locked(raw_item) and target_time is not None:
                    exact_starts[i] = target_time
                    window_starts[i] = window_ends[i] = target_time
                elif i == 0:
                    window_starts[0] = day_start_mins
                    window_ends[0] = day_start_mins
                elif i == n_pois - 1 and is_anchor(i):
                    # Final depot of the day: can be reached anytime after visits conclude
                    window_starts[n_pois - 1] = day_start_mins
                    window_ends[n_pois - 1] = day_end_mins
                elif is_anchor(i):
                    if target_time is None:
                        target_time = day_start_mins + i * 90
                    window_starts[i] = max(
                        day_start_mins, target_time - anchor_tolerance
                    )
                    window_ends[i] = min(day_end_mins, target_time + anchor_tolerance)
                else:
                    # Unlocked POI: derive window from operating hours and scheduled time
                    open_times = (
                        raw_p.get("open_time_mins_by_day") or [day_start_mins] * 7
                    )
                    close_times = (
                        raw_p.get("close_time_mins_by_day") or [day_end_mins] * 7
                    )
                    w_idx = d_idx % 7
                    w_start = (
                        open_times[w_idx]
                        if isinstance(open_times, list)
                        and len(open_times) > w_idx
                        and open_times[w_idx] > 0
                        else day_start_mins
                    )
                    w_end = (
                        close_times[w_idx]
                        if isinstance(close_times, list)
                        and len(close_times) > w_idx
                        and close_times[w_idx] > 0
                        else day_end_mins
                    )
                    # If scheduled time is valid (within day bounds), allow +/- 120m flexibility
                    if target_time is not None and target_time >= day_start_mins:
                        c_start = max(day_start_mins, target_time - 120)
                        c_end = min(day_end_mins, target_time + 120)
                        eff_start = max(c_start, int(w_start))
                        eff_end = min(c_end, int(w_end))
                        if eff_start < eff_end:
                            window_starts[i] = eff_start
                            window_ends[i] = eff_end
                        else:
                            window_starts[i] = max(day_start_mins, int(w_start))
                            window_ends[i] = min(day_end_mins, int(w_end))
                    else:
                        window_starts[i] = max(day_start_mins, int(w_start))
                        window_ends[i] = min(day_end_mins, int(w_end))

            start_node = 0
            fixed_end = is_anchor(n_pois - 1)
            end_node = (n_pois - 1) if fixed_end else -1

            if hasattr(paladio_core, "solve_tsptw"):
                real_indices = await asyncio.to_thread(
                    paladio_core.solve_tsptw,
                    durations,
                    n_pois,
                    dwell_times,
                    window_starts,
                    window_ends,
                    start_node,
                    end_node,
                    fixed_end,
                    100.0,
                )
            else:
                real_indices = await asyncio.to_thread(
                    paladio_core.solve_tsp_tour,
                    durations,
                    n_pois,
                    start_node,
                    end_node,
                    fixed_end,
                )

            if sorted(real_indices) != list(range(n_pois)):
                raise ValueError(
                    f"Day {day_num}: re-optimization omitted or repeated stops"
                )

            # Reconstruct day path with clean sequential timestamps and transit legs
            new_path: list[dict[str, Any]] = []
            cur_clock = day_start_mins

            for step, node_idx in enumerate(real_indices):
                orig_item = poi_indices_map[node_idx]
                cloned_item = copy.deepcopy(orig_item)
                dur = int(dwell_times[node_idx])

                if step > 0:
                    prev_node_idx = real_indices[step - 1]
                    cell = transit_matrix[prev_node_idx][node_idx]
                    t_mins = int(round(float(cell.get("duration_mins", 15))))
                    t_cost = float(cell.get("cost_eur", 0.0))
                    t_dist = float(cell.get("distance_meters", 1000))

                    reach_time = cur_clock + int(t_mins)
                    w_start = int(window_starts[node_idx])
                    cur_clock = max(reach_time, w_start)

                    cloned_item["transit_from_previous"] = {
                        "mode": "walk" if t_mins <= 20 else "transit",
                        "duration_mins": t_mins,
                        "cost_eur": t_cost,
                        "distance_meters": t_dist,
                    }

                exact_start = exact_starts.get(node_idx)
                if exact_start is None:
                    cloned_item["scheduled_start"] = _format_time_hh_mm(cur_clock)
                elif cur_clock != exact_start:
                    # The engine penalizes late arrivals but can still return them.
                    raise ValueError(
                        f"Day {day_num}: cannot reach {poi_entities[node_idx].name} "
                        f"by its locked start time ({_format_time_hh_mm(exact_start)})"
                    )
                cur_clock += dur
                cloned_item["scheduled_end"] = _format_time_hh_mm(cur_clock)
                new_path.append(cloned_item)

            day_itin["path"] = new_path

        # Enrich walking legs turn-by-turn with geometries
        try:
            itinerary = await ensure_walking_legs_populated(
                itinerary, city=city, target_day=target_day
            )
        except Exception as e:
            logger.warning(
                f"Could not populate walking legs after re-optimization: {e}"
            )

        return itinerary
