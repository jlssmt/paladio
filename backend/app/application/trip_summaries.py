"""Compact projections of trip itineraries for dashboard responses.

The dashboard only needs a handful of display fields plus, on demand, the POIs
already scheduled in a trip. Keeping the projection here keeps the full
``itinerary_data`` document out of the dashboard payload and makes the rules
unit-testable without a database.
"""

from __future__ import annotations

from collections.abc import Iterable
from math import isfinite
from typing import Any

_TRANSIT_CATEGORY_TOKENS = ("TRANSIT", "AIRPORT", "STATION", "HOTEL")


def _clean_str(value: Any) -> str | None:
    if isinstance(value, str):
        cleaned = value.strip()
        if cleaned:
            return cleaned
    return None


def _number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not isfinite(number):
        return None
    return number


def _as_dict(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _photo_url(value: Any) -> str | None:
    if isinstance(value, str):
        return _clean_str(value)
    if isinstance(value, dict):
        for key in ("url", "thumbnail_url", "photo_url"):
            url = _clean_str(value.get(key))
            if url:
                return url
    return None


def _iter_days(itinerary_data: Any) -> Iterable[dict[str, Any]]:
    days = _as_dict(itinerary_data).get("days")
    if isinstance(days, list):
        for day in days:
            if isinstance(day, dict):
                yield day


def _iter_path_pois(itinerary_data: Any) -> Iterable[dict[str, Any]]:
    for day in _iter_days(itinerary_data):
        path = _as_dict(day.get("itinerary")).get("path")
        if isinstance(path, list):
            for stop in path:
                poi = _as_dict(stop).get("poi")
                if isinstance(poi, dict):
                    yield poi


def _poi_coordinates(poi: dict[str, Any]) -> tuple[float | None, float | None]:
    location = _as_dict(poi.get("location"))
    lat = _number(poi.get("lat"))
    if lat is None:
        lat = _number(poi.get("latitude"))
    if lat is None:
        lat = _number(location.get("latitude"))
    if lat is None:
        lat = _number(location.get("lat"))
    lng = _number(poi.get("lng"))
    if lng is None:
        lng = _number(poi.get("longitude"))
    if lng is None:
        lng = _number(location.get("longitude"))
    if lng is None:
        lng = _number(location.get("lng"))
    return lat, lng


def summarize_itinerary(
    itinerary_data: Any,
    *,
    include_itinerary_pois: bool = False,
    fallback_title: str | None = None,
) -> dict[str, Any]:
    """Return the dashboard-visible fields of one itinerary document."""
    itin = _as_dict(itinerary_data)
    constraints = _as_dict(itin.get("travel_constraints"))
    manual_constraints = _as_dict(itin.get("manual_constraints"))
    days = list(_iter_days(itin))

    if isinstance(itinerary_data, list):
        # Legacy itineraries can be a bare list of stops; countWaypoints uses its length.
        waypoints_count = len(itinerary_data)
    else:
        waypoints_count = 0
        for day in days:
            path = _as_dict(day.get("itinerary")).get("path")
            if isinstance(path, list):
                waypoints_count += len(path)

    title = (
        _clean_str(itin.get("title"))
        or _clean_str(manual_constraints.get("title"))
        or _clean_str(constraints.get("title"))
        or _clean_str(itin.get("destination"))
        or _clean_str(fallback_title)
        or "Expedition"
    )

    total_trip_cost = _number(itin.get("total_trip_cost"))
    if total_trip_cost is not None and total_trip_cost <= 0:
        total_trip_cost = None

    budget_amount = _number(constraints.get("budget"))
    budget_currency = _clean_str(constraints.get("currency"))
    if budget_currency and not (
        len(budget_currency) == 3 and budget_currency.isalpha()
    ):
        budget_currency = None
    if budget_currency:
        budget_currency = budget_currency.upper()

    cover_photo = None
    photos = itin.get("photos")
    if isinstance(photos, list):
        for photo in photos:
            cover_photo = _photo_url(photo)
            if cover_photo:
                break
    if not cover_photo:
        cover_photo = _photo_url(itin.get("cover_photo")) or _photo_url(
            itin.get("photo_url")
        )
    if not cover_photo:
        for poi in _iter_path_pois(itin):
            cover_photo = _photo_url(poi.get("photo_url")) or _photo_url(
                poi.get("thumbnail_url")
            )
            if cover_photo:
                break

    return_time = None
    if days:
        last_day = days[-1]
        flight_info = _as_dict(last_day.get("flight_info"))
        for key in ("arrival_time", "departure_time"):
            return_time = _clean_str(flight_info.get(key))
            if return_time:
                break
        if not return_time:
            path = _as_dict(last_day.get("itinerary")).get("path")
            if isinstance(path, list) and path:
                last_stop = _as_dict(path[-1])
                for key in ("departure_time", "arrival_time"):
                    return_time = _clean_str(last_stop.get(key))
                    if return_time:
                        break

    itinerary_pois = None
    if include_itinerary_pois:
        itinerary_pois = []
        seen: set[tuple[str, str]] = set()
        for poi in _iter_path_pois(itin):
            name = _clean_str(poi.get("name"))
            if not name:
                continue
            poi_id = _clean_str(poi.get("id"))
            key = (poi_id or "", name.lower())
            if key in seen:
                continue
            seen.add(key)
            lat, lng = _poi_coordinates(poi)
            location = _as_dict(poi.get("location"))
            itinerary_pois.append(
                {
                    "id": poi_id,
                    "name": name,
                    "category": _clean_str(poi.get("category")),
                    "city": _clean_str(poi.get("city"))
                    or _clean_str(location.get("city")),
                    "country": _clean_str(poi.get("country"))
                    or _clean_str(location.get("country")),
                    "description": _clean_str(poi.get("description")),
                    "photo_url": _photo_url(poi.get("photo_url"))
                    or _photo_url(poi.get("thumbnail_url")),
                    "formatted_address": _clean_str(poi.get("formatted_address"))
                    or _clean_str(poi.get("address")),
                    "lat": lat,
                    "lng": lng,
                    "duration_mins": _number(
                        poi.get("duration_mins") or poi.get("durationMins")
                    ),
                    "cost_eur": _number(poi.get("cost_eur") or poi.get("costEur")),
                }
            )

    return {
        "title": title,
        "waypoints_count": waypoints_count,
        "total_trip_cost": total_trip_cost,
        "budget_amount": budget_amount,
        "budget_currency": budget_currency,
        "pace": _clean_str(constraints.get("pace")),
        "cover_photo": cover_photo,
        "return_time": return_time,
        "itinerary_pois": itinerary_pois,
    }


def _candidate_pois(itinerary_data: Any) -> Iterable[dict[str, Any]]:
    itin = _as_dict(itinerary_data)
    pools = (
        itin.get("candidates"),
        itin.get("recommendations"),
        itin.get("discovered_pois"),
        itin.get("unselected_pois"),
        itin.get("dropped_pois"),
    )
    for pool in pools:
        if isinstance(pool, list):
            for item in pool:
                poi = _as_dict(item).get("poi")
                yield poi if isinstance(poi, dict) else _as_dict(item)
    for day in _iter_days(itin):
        for key in ("zone_candidates", "dropped_pois"):
            pool = day.get(key)
            if isinstance(pool, list):
                for item in pool:
                    poi = _as_dict(item).get("poi")
                    yield poi if isinstance(poi, dict) else _as_dict(item)


def _taste_match(poi: dict[str, Any]) -> float | None:
    for key in ("taste_match", "similarity"):
        value = _number(poi.get(key))
        if value is not None:
            return value
    scoring = _as_dict(poi.get("scoring"))
    for key in ("taste_match", "similarity"):
        value = _number(scoring.get(key))
        if value is not None:
            return value
    return None


def build_recommendation_pool(
    trips: Iterable[tuple[str, str, Any]], *, limit: int = 200
) -> tuple[list[str], list[dict[str, Any]]]:
    """Collect visited POI keys and unvisited itinerary candidates.

    Access rules stay with the endpoint: this function only projects whatever
    trips the caller was allowed to load.
    """
    trip_list = list(trips)

    visited_keys: set[str] = set()
    for _, _, itinerary_data in trip_list:
        for poi in _iter_path_pois(itinerary_data):
            poi_id = _clean_str(poi.get("id"))
            name = _clean_str(poi.get("name"))
            if poi_id:
                visited_keys.add(poi_id.lower())
            if name:
                visited_keys.add(name.lower())

    recommendations: list[dict[str, Any]] = []
    seen_names: set[str] = set()
    for trip_id, destination, itinerary_data in trip_list:
        for poi in _candidate_pois(itinerary_data):
            name = _clean_str(poi.get("name"))
            if not name:
                continue
            poi_id = _clean_str(poi.get("id"))
            name_key = name.lower()
            if name_key in visited_keys or (poi_id and poi_id.lower() in visited_keys):
                continue
            category = _clean_str(poi.get("category")) or ""
            if any(token in category.upper() for token in _TRANSIT_CATEGORY_TOKENS):
                continue
            if name_key in seen_names:
                continue
            seen_names.add(name_key)
            lat, lng = _poi_coordinates(poi)
            location = _as_dict(poi.get("location"))
            recommendations.append(
                {
                    "id": poi_id,
                    "name": name,
                    "city": _clean_str(poi.get("city"))
                    or _clean_str(location.get("city"))
                    or _clean_str(destination),
                    "category": category or None,
                    "description": _clean_str(poi.get("description")),
                    "photo_url": _photo_url(poi.get("photo_url"))
                    or _photo_url(poi.get("thumbnail_url")),
                    "lat": lat,
                    "lng": lng,
                    "taste_match": _taste_match(poi),
                    "trip_id": _clean_str(trip_id),
                    "trip_destination": _clean_str(destination),
                }
            )

    recommendations.sort(
        key=lambda poi: (
            poi.get("taste_match")
            if isinstance(poi.get("taste_match"), (int, float))
            else -1
        ),
        reverse=True,
    )
    return sorted(visited_keys), recommendations[:limit]
