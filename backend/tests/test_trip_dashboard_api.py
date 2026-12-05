import json
import uuid

import pytest
from httpx import AsyncClient


def _trip_payload(tag: str, index: int) -> dict:
    prefix = f"{tag}-{index}"
    path = [
        {
            "poi": {
                "id": f"poi-{prefix}-{stop}",
                "name": f"Synthetic stop {prefix}-{stop}",
                "city": "Lisbon",
                "category": "attraction",
                "description": "Synthetic itinerary stop " * 40,
                "photo_url": f"https://example.invalid/stop-{prefix}-{stop}.jpg",
                "location": {"latitude": 38.7, "longitude": -9.1},
            },
            "transit_from_previous": {
                "mode": "walk",
                "geometry": [[0.0, 0.0], [1.0, 1.0]] * 200,
            },
        }
        for stop in range(8)
    ]
    return {
        "destination": "Lisbon",
        "start_date": "2027-04-01",
        "end_date": "2027-04-05",
        "itinerary_data": {
            "title": f"Synthetic trip {prefix}",
            "total_trip_cost": 900 + index,
            "photos": [f"https://example.invalid/cover-{prefix}.jpg"],
            "travel_constraints": {
                "budget": 1500,
                "currency": "EUR",
                "pace": "balanced",
            },
            "days": [{"day": day, "itinerary": {"path": path}} for day in range(1, 6)],
            "candidates": [
                {
                    "id": f"candidate-{prefix}",
                    "name": f"Synthetic candidate {prefix}",
                    "category": "museum",
                    "photo_url": f"https://example.invalid/candidate-{prefix}.jpg",
                    "scoring": {"taste_match": 0.95},
                },
                {
                    "id": f"poi-{prefix}-0",
                    "name": f"Synthetic stop {prefix}-0",
                    "category": "attraction",
                },
            ],
        },
    }


@pytest.mark.asyncio
async def test_dashboard_summaries_are_lightweight_and_keep_full_list_contract(
    async_client: AsyncClient,
):
    uid = uuid.uuid4().hex[:8]
    register = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"summary_{uid}@paladio.com",
            "username": f"summary_{uid}",
            "password": "passwordA123",
        },
    )
    assert register.status_code == 201, register.text
    headers = {"Authorization": f"Bearer {register.json()['access_token']}"}

    created = []
    for index in range(2):
        res = await async_client.post(
            "/api/trips/", json=_trip_payload(uid, index), headers=headers
        )
        assert res.status_code == 201, res.text
        created.append(res.json())

    full_res = await async_client.get("/api/trips/", headers=headers)
    assert full_res.status_code == 200
    full_trips = full_res.json()
    assert {trip["id"] for trip in created} <= {trip["id"] for trip in full_trips}
    assert all("itinerary_data" in trip for trip in full_trips)

    summary_res = await async_client.get(
        "/api/trips/dashboard/summaries", headers=headers
    )
    assert summary_res.status_code == 200, summary_res.text
    summaries = summary_res.json()
    assert {trip["id"] for trip in created} <= {trip["id"] for trip in summaries}
    summary = next(item for item in summaries if item["id"] == created[1]["id"])
    assert "itinerary_data" not in summary
    assert summary["title"] == f"Synthetic trip {uid}-1"
    assert summary["waypoints_count"] == 40
    assert summary["total_trip_cost"] == 901
    assert summary["budget_amount"] == 1500
    assert summary["budget_currency"] == "EUR"
    assert summary["pace"] == "balanced"
    assert summary["cover_photo"] == f"https://example.invalid/cover-{uid}-1.jpg"
    assert len(summary["participants"]) == 1
    assert "itinerary_pois" not in summary

    on_demand_res = await async_client.get(
        "/api/trips/dashboard/summaries?include_itinerary_pois=true",
        headers=headers,
    )
    assert on_demand_res.status_code == 200
    on_demand = {item["id"]: item for item in on_demand_res.json()}[created[1]["id"]]
    assert len(on_demand["itinerary_pois"]) == 8
    assert on_demand["itinerary_pois"][0]["id"] == f"poi-{uid}-1-0"

    created_ids = {trip["id"] for trip in created}
    summary_fixture = [trip for trip in summaries if trip["id"] in created_ids]
    full_fixture = [trip for trip in full_trips if trip["id"] in created_ids]
    assert len(json.dumps(summary_fixture)) * 5 < len(json.dumps(full_fixture))


@pytest.mark.asyncio
async def test_dashboard_endpoints_require_authentication(async_client: AsyncClient):
    for path in (
        "/api/trips/dashboard/summaries",
        "/api/trips/dashboard/recommendations",
    ):
        response = await async_client.get(path)
        assert response.status_code == 401


@pytest.mark.asyncio
async def test_dashboard_endpoints_keep_legacy_universal_trip_access(
    async_client: AsyncClient,
):
    uid = uuid.uuid4().hex[:8]
    auth = {}
    for suffix in ("a", "b"):
        register = await async_client.post(
            "/api/auth/register",
            json={
                "email": f"legacy_{suffix}_{uid}@paladio.com",
                "username": f"legacy_{suffix}_{uid}",
                "password": "passwordA123",
            },
        )
        assert register.status_code == 201, register.text
        auth[suffix] = {"Authorization": f"Bearer {register.json()['access_token']}"}

    created = await async_client.post(
        "/api/trips/", json=_trip_payload(uid, 0), headers=auth["a"]
    )
    assert created.status_code == 201, created.text
    trip_id = created.json()["id"]

    summaries = await async_client.get(
        "/api/trips/dashboard/summaries", headers=auth["b"]
    )
    assert summaries.status_code == 200
    assert trip_id in {trip["id"] for trip in summaries.json()}

    recommendations = await async_client.get(
        "/api/trips/dashboard/recommendations", headers=auth["b"]
    )
    assert recommendations.status_code == 200
    assert f"Synthetic candidate {uid}-0" in {
        poi["name"] for poi in recommendations.json()["recommendations"]
    }


@pytest.mark.asyncio
async def test_dashboard_recommendations_exclude_visited_itinerary_pois(
    async_client: AsyncClient,
):
    uid = uuid.uuid4().hex[:8]
    register = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"recommend_{uid}@paladio.com",
            "username": f"recommend_{uid}",
            "password": "passwordA123",
        },
    )
    assert register.status_code == 201, register.text
    headers = {"Authorization": f"Bearer {register.json()['access_token']}"}
    created = await async_client.post(
        "/api/trips/", json=_trip_payload(uid, 0), headers=headers
    )
    assert created.status_code == 201, created.text

    res = await async_client.get(
        "/api/trips/dashboard/recommendations", headers=headers
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    names = {poi["name"] for poi in payload["recommendations"]}
    assert f"Synthetic candidate {uid}-0" in names
    assert f"Synthetic stop {uid}-0-0" not in names
    assert f"poi-{uid}-0-0" in payload["visited_keys"]
    assert "itinerary_data" not in res.text
