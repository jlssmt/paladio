"""Keyless Google Maps place search for the Plan place search.

Google's public Maps search payload is unofficial and can change without
notice. This module keeps the parser small and fail-closed: any unexpected
shape returns no results so callers can fall back to the local catalog.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from typing import Any

import httpx

logger = logging.getLogger(__name__)

GOOGLE_MAPS_SEARCH_URL = "https://www.google.com/search"
GOOGLE_MAPS_USER_AGENT = "Paladio/3.1 (place search)"
MAX_QUERY_LENGTH = 160
MAX_RESPONSE_BYTES = 1_500_000
MAX_RESULTS = 20
REQUEST_TIMEOUT_SECONDS = 4.5
TOTAL_LOOKUP_TIMEOUT_SECONDS = 6.0

_ANTI_XSSI_RE = re.compile(r"^\)\]\}'\s*")
_UNSAFE_QUERY_RE = re.compile(r"[!\x00-\x1f\x7f]")
_PLACE_ID_RE = re.compile(r"[^A-Za-z0-9_-]+")
_DAY_ORDER = {
    "Monday": 1,
    "Tuesday": 2,
    "Wednesday": 3,
    "Thursday": 4,
    "Friday": 5,
    "Saturday": 6,
    "Sunday": 7,
}


def normalize_google_query(query: str, city: str = "") -> str:
    """Collapse whitespace and append the destination city when needed."""
    raw_query = query or ""
    raw_city = city or ""
    if _UNSAFE_QUERY_RE.search(raw_query) or _UNSAFE_QUERY_RE.search(raw_city):
        raise ValueError("Google place query contains unsupported characters")
    clean_query = " ".join(raw_query.split())
    clean_city = " ".join(raw_city.split())
    if not clean_query:
        raise ValueError("Google place query is empty")
    if clean_city and clean_city.casefold() not in clean_query.casefold():
        clean_query = f"{clean_query} in {clean_city}"
    if len(clean_query) > MAX_QUERY_LENGTH:
        raise ValueError("Google place query is too long")
    return clean_query


def build_google_maps_pb(query: str, center_lat: float, center_lon: float) -> str:
    """Build the public Maps viewport payload around the destination centre."""
    return (
        f"!1s{query}!4m8!1m3!1d25229.167291701906"
        f"!2d{center_lon:.6f}!3d{center_lat:.6f}"
        "!3m2!1i1024!2i768!4f13.1!7i20!10b1"
    )


def _at(value: Any, *path: int) -> Any:
    for index in path:
        if not isinstance(value, list) or index < 0 or index >= len(value):
            return None
        value = value[index]
    return value


def _as_float(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _as_text(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = " ".join(value.split())
    return text or None


def _contains_text(value: Any, needle: str) -> bool:
    if isinstance(value, str):
        return needle in value.casefold()
    if isinstance(value, list):
        return any(_contains_text(item, needle) for item in value)
    if isinstance(value, dict):
        return any(_contains_text(item, needle) for item in value.values())
    return False


def _parse_hours(node: list[Any]) -> tuple[list[str], str | None]:
    hours_block = _at(node, 203)
    weekly = _at(hours_block, 0)
    if not isinstance(weekly, list):
        return [], _hours_summary(hours_block)

    rows: list[tuple[int, str, str]] = []
    for row in weekly:
        if not isinstance(row, list):
            continue
        day = _as_text(_at(row, 0))
        if not day:
            continue
        day_number = _at(row, 1)
        if not isinstance(day_number, int) or day_number not in range(1, 8):
            day_number = _DAY_ORDER.get(day, 7)
        intervals = _at(row, 3)
        labels: list[str] = []
        if isinstance(intervals, list):
            for interval in intervals:
                label = _as_text(_at(interval, 0))
                if label:
                    labels.append(label)
        if labels:
            rows.append((day_number, day, ", ".join(labels)))

    rows.sort(key=lambda item: item[0])
    return [f"{day}: {label}" for _, day, label in rows], _hours_summary(hours_block)


def _hours_summary(hours_block: Any) -> str | None:
    status = _at(hours_block, 1)
    if not isinstance(status, list):
        return None
    for path in ((4, 0), (5, 0), (8, 0)):
        text = _as_text(_at(status, *path))
        if text and text not in _DAY_ORDER:
            return text
    return None


def _place_id(node: list[Any], name: str, lat: float, lng: float) -> str:
    for candidate in (_at(node, 78), _at(node, 0)):
        text = _as_text(candidate)
        if text:
            safe = _PLACE_ID_RE.sub("-", text).strip("-_")
            if safe:
                return f"google-{safe[:120]}"
    safe_name = _PLACE_ID_RE.sub("-", name.casefold()).strip("-_")
    return f"google-{safe_name[:80]}-{lat:.5f}-{lng:.5f}"


def _parse_node(node: Any) -> dict[str, Any] | None:
    if not isinstance(node, list):
        return None
    closure_flag = _at(node, 23)
    if (
        closure_flag == 1
        or _contains_text(_at(node, 203), "permanently closed")
        or _contains_text(_at(node, 4), "permanently closed")
    ):
        return None
    name = _as_text(_at(node, 11))
    coords = _at(node, 9)
    lat = _as_float(_at(coords, 2))
    lng = _as_float(_at(coords, 3))
    if not name or lat is None or lng is None:
        return None
    if not (-90 <= lat <= 90 and -180 <= lng <= 180):
        return None

    rating = _as_float(_at(node, 4, 7))
    if rating is not None and not 0 < rating <= 5:
        rating = None
    reviews = _at(node, 4, 8)
    review_count = reviews if isinstance(reviews, int) and reviews >= 0 else None

    address = _as_text(_at(node, 39))
    if not address:
        address_lines = _at(node, 2)
        if isinstance(address_lines, list):
            address = (
                ", ".join(
                    line for line in (_as_text(part) for part in address_lines) if line
                )
                or None
            )

    category = _as_text(_at(node, 13, 0)) or ""
    hours, hours_summary = _parse_hours(node)
    if any("permanently closed" in line.casefold() for line in hours):
        return None

    scoring: dict[str, Any] = {}
    if rating is not None:
        scoring["rating"] = rating
    if review_count is not None:
        scoring["reviews"] = review_count

    return {
        "id": _place_id(node, name, lat, lng),
        "name": name,
        "category": category,
        "lat": lat,
        "lng": lng,
        "duration_mins": 0,
        "cost_eur": 0.0,
        "similarity": 0.0,
        "match_type": "google_place",
        "source": "google",
        "rating": rating,
        "review_count": review_count,
        "scoring": scoring,
        "address": address,
        "hours": hours or None,
        "hours_summary": hours_summary,
        "cost_known": False,
        "duration_known": False,
    }


def parse_google_places_response(text: str) -> list[dict[str, Any]]:
    """Parse Google's anti-XSSI Maps payload into small place records."""
    if not isinstance(text, str) or not text.strip():
        return []
    body = _ANTI_XSSI_RE.sub("", text.lstrip(), count=1)
    try:
        data = json.loads(body)
    except (json.JSONDecodeError, TypeError, ValueError):
        return []
    entries = _at(data, 0, 1)
    if not isinstance(entries, list):
        return []

    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in entries:
        place = _parse_node(_at(entry, 14))
        if not place:
            continue
        base_id = str(place["id"])
        unique_id = base_id
        suffix = 2
        while unique_id in seen:
            unique_id = f"{base_id}-{suffix}"
            suffix += 1
        place["id"] = unique_id
        seen.add(unique_id)
        results.append(place)
        if len(results) >= MAX_RESULTS:
            break
    return results


async def _read_google_response(
    client: httpx.AsyncClient, params: dict[str, str]
) -> str:
    async with client.stream(
        "GET",
        GOOGLE_MAPS_SEARCH_URL,
        params=params,
        headers={"User-Agent": GOOGLE_MAPS_USER_AGENT},
    ) as response:
        if response.status_code != 200:
            return ""
        content = bytearray()
        async for chunk in response.aiter_bytes():
            if len(content) + len(chunk) > MAX_RESPONSE_BYTES:
                return ""
            content.extend(chunk)
        return content.decode(response.encoding or "utf-8", errors="replace")


async def search_google_places(
    query: str,
    city: str,
    center_lat: float,
    center_lon: float,
    limit: int = MAX_RESULTS,
    client: httpx.AsyncClient | None = None,
) -> list[dict[str, Any]]:
    """Fetch and parse Google Maps results. Failures return an empty list."""
    try:
        clean_query = normalize_google_query(query, city)
    except ValueError:
        return []
    if not (-90 <= center_lat <= 90 and -180 <= center_lon <= 180):
        return []
    result_limit = max(1, min(int(limit), MAX_RESULTS))
    own_client = client is None
    if client is None:
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(REQUEST_TIMEOUT_SECONDS, connect=3.0),
            follow_redirects=False,
        )
    try:
        text = await asyncio.wait_for(
            _read_google_response(
                client,
                {
                    "tbm": "map",
                    "q": clean_query,
                    "hl": "en",
                    "pb": build_google_maps_pb(clean_query, center_lat, center_lon),
                },
            ),
            timeout=TOTAL_LOOKUP_TIMEOUT_SECONDS,
        )
        return parse_google_places_response(text)[:result_limit]
    except (TimeoutError, httpx.HTTPError, OSError, ValueError, TypeError) as exc:
        logger.warning("Google place search unavailable: %s", type(exc).__name__)
        return []
    finally:
        if own_client:
            await client.aclose()
