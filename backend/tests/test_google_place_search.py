import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from app.services.google_place_search import (
    GOOGLE_MAPS_SEARCH_URL,
    MAX_QUERY_LENGTH,
    MAX_RESPONSE_BYTES,
    normalize_google_query,
    parse_google_places_response,
    search_google_places,
)
from httpx import AsyncClient


def _entry(node: list | None) -> list:
    entry: list = [None] * 15
    entry[14] = node
    return entry


def _node(
    *,
    place_id: str = "ChIJsynthetic-place",
    name: str = "Synthetic Coffee House",
    lat: float = 38.7223,
    lng: float = -9.1393,
    rating: float | None = 4.7,
    reviews: int | None = 321,
    address: str | None = "1 Test Square, Testville",
    category: str | None = "Coffee shop",
    status: str = "Closed · Opens 8 am Sun",
    weekly: list | None = None,
) -> list:
    node: list = [None] * 204
    node[0] = "public-place-token"
    node[2] = ["1 Test Square", "0000 Testville", "Testland"] if address else []
    node[4] = [None, None, None, None, None, None, None, rating, reviews]
    node[9] = [None, None, lat, lng]
    node[11] = name
    node[13] = [category] if category else []
    node[39] = address
    node[78] = place_id
    if weekly is None:
        weekly = [
            ["Saturday", 6, [2026, 12, 5], [["8 am–5 pm"]], 0, 1],
            ["Sunday", 7, [2026, 12, 6], [["8 am–5 pm"]], 0, 1],
            ["Monday", 1, [2026, 12, 7], [["8 am–5 pm"]], 0, 1],
            ["Tuesday", 2, [2026, 12, 8], [], 1, 1],
            ["Wednesday", 3, [2026, 12, 9], [["8 am–5 pm"]], 0, 1],
            ["Thursday", 4, [2026, 12, 10], [["8 am–5 pm"]], 0, 1],
            ["Friday", 5, [2026, 12, 11], [["8 am–5 pm"]], 0, 1],
        ]
    if weekly or status:
        first_day = weekly[0] if weekly else None
        node[203] = [
            weekly,
            [first_day, None, 5, None, [status], [status], None, [24], ["Closed"]],
        ]
    return node


def _payload(*entries: list) -> str:
    return ")]}'\n" + json.dumps([["synthetic query", list(entries)]])


def test_parse_google_places_full_partial_closed_and_alternate_paths():
    full = _node()
    partial = _node(
        place_id="ChIJpartial",
        name="Partial Place",
        lat=48.8566,
        lng=2.3522,
        rating=None,
        reviews=None,
        address=None,
        category=None,
        status="",
        weekly=[],
    )
    closed_by_status = _node(
        place_id="ChIJclosed-status",
        name="Closed By Status",
        status="Permanently closed",
    )
    closed_by_flag = _node(
        place_id="ChIJclosed-flag",
        name="Closed By Flag",
        status="Open · Closes 6 pm",
    )
    closed_by_flag[23] = 1
    open_flag = _node(place_id="ChIJopen-flag", name="Open Flag", status="Open")
    open_flag[23] = 0
    invalid = _node(place_id="ChIJinvalid", name="No Coordinates", lat=0, lng=0)
    invalid[9] = [None, None, "not-a-number", None]

    # Full node is at index 0, matching Google's exact-lookup shape.
    results = parse_google_places_response(
        _payload(
            _entry(full),
            _entry(partial),
            _entry(closed_by_status),
            _entry(closed_by_flag),
            _entry(open_flag),
            _entry(invalid),
        )
    )

    assert [item["name"] for item in results] == [
        "Synthetic Coffee House",
        "Partial Place",
        "Open Flag",
    ]
    first = results[0]
    assert first["id"] == "google-ChIJsynthetic-place"
    assert first["source"] == "google"
    assert first["match_type"] == "google_place"
    assert first["lat"] == pytest.approx(38.7223)
    assert first["lng"] == pytest.approx(-9.1393)
    assert first["rating"] == pytest.approx(4.7)
    assert first["review_count"] == 321
    assert first["address"] == "1 Test Square, Testville"
    assert first["hours"][0] == "Monday: 8 am–5 pm"
    assert first["hours"][1] == "Wednesday: 8 am–5 pm"
    assert not any(line.startswith("Tuesday") for line in first["hours"])
    assert first["hours_summary"] == "Closed · Opens 8 am Sun"
    assert first["cost_known"] is False
    assert first["duration_known"] is False
    assert first["cost_eur"] == 0.0
    assert first["duration_mins"] == 0

    partial_result = results[1]
    assert partial_result["rating"] is None
    assert partial_result["hours"] is None
    assert partial_result["hours_summary"] is None
    assert partial_result["address"] is None
    assert partial_result["category"] == ""


def test_parse_google_places_rejects_malformed_payloads():
    assert parse_google_places_response("") == []
    assert parse_google_places_response("<html>consent</html>") == []
    assert parse_google_places_response(")]}'\n{not json") == []
    assert parse_google_places_response(json.dumps({"unexpected": True})) == []
    assert parse_google_places_response(json.dumps([["q", None]])) == []

    raw_json = json.dumps([["q", [_entry(_node())]]])
    assert len(parse_google_places_response(raw_json)) == 1


def test_normalize_google_query_adds_city_and_rejects_pb_injection():
    assert normalize_google_query("  cafes  ", " Lisbon ") == "cafes in Lisbon"
    assert normalize_google_query("cafes in Lisbon", "Lisbon") == "cafes in Lisbon"
    with pytest.raises(ValueError):
        normalize_google_query("cafes!1sLisbon", "Lisbon")
    with pytest.raises(ValueError):
        normalize_google_query("cafes\nLisbon", "Lisbon")
    with pytest.raises(ValueError):
        normalize_google_query("", "Lisbon")
    with pytest.raises(ValueError):
        normalize_google_query("a" * (MAX_QUERY_LENGTH + 1), "")


@pytest.mark.asyncio
async def test_search_google_places_builds_bounded_fixed_https_request():
    requests: list[httpx.Request] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        assert request.url.scheme == "https"
        assert request.url.host == "www.google.com"
        assert request.url.path == "/search"
        assert request.url.params["tbm"] == "map"
        assert request.url.params["q"] == "synthetic cafes in Testville"
        assert request.url.params["hl"] == "en"
        assert "!2d1.234500!3d45.678900" in request.url.params["pb"]
        assert request.headers["user-agent"] == "Paladio/3.1 (place search)"
        return httpx.Response(200, text=_payload(_entry(_node())))

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        results = await search_google_places(
            "synthetic cafes",
            "Testville",
            45.6789,
            1.2345,
            limit=1,
            client=client,
        )

    assert len(requests) == 1
    assert len(results) == 1
    assert results[0]["name"] == "Synthetic Coffee House"
    assert results[0]["id"].startswith("google-")


@pytest.mark.asyncio
async def test_search_google_places_timeout_and_server_error_return_empty():
    async def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("upstream timeout", request=request)

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(timeout_handler)
    ) as client:
        assert (
            await search_google_places("cafes", "Testville", 1.0, 2.0, client=client)
            == []
        )

    async def error_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="unavailable")

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(error_handler)
    ) as client:
        assert (
            await search_google_places("cafes", "Testville", 1.0, 2.0, client=client)
            == []
        )

    async def oversized_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 1))

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(oversized_handler)
    ) as client:
        assert (
            await search_google_places("cafes", "Testville", 1.0, 2.0, client=client)
            == []
        )


@pytest.mark.asyncio
async def test_google_search_endpoint_requires_authentication(
    async_client: AsyncClient,
):
    response = await async_client.post(
        "/api/pois/google-search",
        json={"query": "cafes", "city": "Testville"},
    )
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_google_search_endpoint_returns_google_source(async_client: AsyncClient):
    from app.api.deps import get_current_user
    from app.main import app

    city = SimpleNamespace(name="Testville", center_lat=45.6789, center_lon=1.2345)
    item = {
        "id": "google-ChIJsynthetic",
        "name": "Synthetic Coffee House",
        "category": "Coffee shop",
        "lat": 45.6789,
        "lng": 1.2345,
        "duration_mins": 0,
        "cost_eur": 0.0,
        "similarity": 0.0,
        "match_type": "google_place",
        "source": "google",
        "rating": 4.7,
        "review_count": 321,
        "scoring": {"rating": 4.7, "reviews": 321},
        "address": "1 Test Square, Testville",
        "hours": ["Monday: 8 am–5 pm"],
        "hours_summary": "Closed · Opens 8 am Sun",
        "cost_known": False,
        "duration_known": False,
    }
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="synthetic-user"
    )
    try:
        with (
            patch(
                "app.api.pois.SqlCityRepository.find_by_name_or_alias",
                new=AsyncMock(return_value=city),
            ),
            patch(
                "app.api.pois.search_google_places",
                new=AsyncMock(return_value=[item]),
            ) as search,
        ):
            response = await async_client.post(
                "/api/pois/google-search",
                json={"query": "cafes", "city": "Testville", "limit": 5},
            )
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["search_source"] == "google"
    assert body["search_type"] == "google_maps"
    assert body["exact_match_found"] is False
    assert body["exact_match"] is None
    assert body["total"] == 1
    assert body["results"][0]["id"] == "google-ChIJsynthetic"
    assert body["results"][0]["source"] == "google"
    assert body["results"][0]["rating"] == pytest.approx(4.7)
    assert body["results"][0]["hours_summary"] == "Closed · Opens 8 am Sun"
    search.assert_awaited_once_with("cafes", "Testville", 45.6789, 1.2345, limit=5)


@pytest.mark.asyncio
async def test_google_search_endpoint_rejects_injection_and_unbounded_limit(
    async_client: AsyncClient,
):
    from app.api.deps import get_current_user
    from app.main import app

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="synthetic-user"
    )
    try:
        injected = await async_client.post(
            "/api/pois/google-search",
            json={"query": "cafes!1sLisbon", "city": "Testville"},
        )
        oversized = await async_client.post(
            "/api/pois/google-search",
            json={"query": "cafes", "city": "Testville", "limit": 50},
        )
        extra = await async_client.post(
            "/api/pois/google-search",
            json={"query": "cafes", "city": "Testville", "user_id": "nope"},
        )
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert injected.status_code == 422
    assert oversized.status_code == 422
    assert extra.status_code == 422


@pytest.mark.asyncio
async def test_google_search_endpoint_empty_results_signal_catalog_fallback(
    async_client: AsyncClient,
):
    from app.api.deps import get_current_user
    from app.main import app

    city = SimpleNamespace(name="Testville", center_lat=45.6789, center_lon=1.2345)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="synthetic-user"
    )
    try:
        with (
            patch(
                "app.api.pois.SqlCityRepository.find_by_name_or_alias",
                new=AsyncMock(return_value=city),
            ),
            patch(
                "app.api.pois.search_google_places",
                new=AsyncMock(return_value=[]),
            ),
        ):
            response = await async_client.post(
                "/api/pois/google-search",
                json={"query": "cafes", "city": "Testville"},
            )
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 200
    body = response.json()
    assert body["search_source"] == "google"
    assert body["search_type"] == "google_maps_empty"
    assert body["exact_match_found"] is False
    assert body["exact_match"] is None
    assert body["results"] == []
    assert body["total"] == 0


def test_fixed_google_host_constant():
    assert GOOGLE_MAPS_SEARCH_URL == "https://www.google.com/search"
