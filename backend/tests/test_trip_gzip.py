import gzip
import json
from datetime import datetime, timezone

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from app.db.models import TripModel, TripParticipantModel
from app.db.session import get_db
from app.main import app

TRIP_ID = "trip-gzip-158"
CREATED_AT = datetime(2026, 1, 1, tzinfo=timezone.utc)


def _synthetic_itinerary() -> dict:
    days = []
    for day in range(1, 11):
        path = []
        for stop in range(1, 21):
            path.append(
                {
                    "poi": {
                        "id": f"poi-{day}-{stop}",
                        "name": f"Synthetic museum {day}-{stop}",
                        "category": "MUSEUM",
                        "description": (
                            "A representative synthetic attraction description "
                            "with enough repeated text to exercise HTTP compression."
                        ),
                    },
                    "arrival_time": f"{9 + (stop % 8):02d}:00",
                    "duration_mins": 60,
                }
            )
        days.append(
            {
                "day": day,
                "theme": f"Synthetic day {day}",
                "itinerary": {"path": path},
            }
        )

    return {
        "title": "Synthetic gzip itinerary",
        "travel_constraints": {
            "origin_iata": "AAA",
            "destination_iata": "BBB",
            "corridor": "AAA → BBB",
        },
        "days": days,
    }


class _Result:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value

    def scalar(self):
        return self._value

    def scalars(self):
        return self

    def all(self):
        return self._value


class _FakeSession:
    def __init__(self, trip, participants):
        self.trip = trip
        self.participants = participants

    async def execute(self, statement):
        description = statement.column_descriptions[0]
        if description["name"] == "count":
            return _Result(0)
        entity = description["entity"]
        if entity is TripModel:
            return _Result(self.trip)
        if entity is TripParticipantModel:
            return _Result(self.participants)
        raise AssertionError(f"Unexpected query: {statement}")


@pytest_asyncio.fixture
async def gzip_client(monkeypatch):
    trip = TripModel(
        id=TRIP_ID,
        user_id=None,
        destination="Synthetic City",
        start_date="2026-01-01",
        end_date="2026-01-10",
        itinerary_data=_synthetic_itinerary(),
        status="active",
        revision=3,
        created_at=CREATED_AT,
    )
    participant = TripParticipantModel(
        id="participant-gzip-158",
        trip_id=TRIP_ID,
        user_id=None,
        name="Synthetic Traveler",
        email=None,
        role="organizer",
        created_at=CREATED_AT,
    )
    session = _FakeSession(trip, [participant])

    async def override_get_db():
        yield session

    app.dependency_overrides[get_db] = override_get_db
    monkeypatch.setattr("app.api.trips._resolve_trip_timezone", lambda trip: None)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client

    app.dependency_overrides.pop(get_db, None)


async def _raw_get(client: AsyncClient, path: str, accept_encoding: str):
    async with client.stream(
        "GET", path, headers={"Accept-Encoding": accept_encoding}
    ) as response:
        body = b"".join([chunk async for chunk in response.aiter_raw()])
    return response, body


@pytest.mark.asyncio
@pytest.mark.parametrize("accept_encoding", ["gzip", "GZIP", "br, gzip;q=0.5"])
async def test_trip_json_negotiates_gzip_with_identical_payload(
    gzip_client, accept_encoding
):
    path = f"/api/trips/{TRIP_ID}"
    plain_response, plain_body = await _raw_get(gzip_client, path, "identity")
    gzip_response, gzip_body = await _raw_get(gzip_client, path, accept_encoding)

    assert plain_response.status_code == 200
    assert gzip_response.status_code == 200
    assert plain_response.headers["content-type"].startswith("application/json")
    assert (
        gzip_response.headers["content-type"] == plain_response.headers["content-type"]
    )
    assert "content-encoding" not in plain_response.headers
    assert gzip_response.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in plain_response.headers["vary"].lower()
    assert "accept-encoding" in gzip_response.headers["vary"].lower()
    assert int(gzip_response.headers["content-length"]) == len(gzip_body)

    decoded = gzip.decompress(gzip_body)
    assert decoded == plain_body
    assert json.loads(decoded) == json.loads(plain_body)
    assert json.loads(decoded)["id"] == TRIP_ID
    assert len(decoded) > 10_000
    assert len(gzip_body) < len(decoded) * 0.5


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "accept_encoding", ["identity", "gzip;q=0", "gzip;q=0.0", "br"]
)
async def test_trip_json_stays_plain_when_gzip_is_disabled(
    gzip_client, accept_encoding
):
    response, body = await _raw_get(
        gzip_client, f"/api/trips/{TRIP_ID}", accept_encoding
    )

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert "accept-encoding" in response.headers["vary"].lower()
    assert json.loads(body)["id"] == TRIP_ID


@pytest.mark.asyncio
async def test_gzip_stays_scoped_to_trip_reads(gzip_client):
    response, body = await _raw_get(gzip_client, "/health", "gzip")

    assert response.status_code == 200
    assert "content-encoding" not in response.headers
    assert json.loads(body)["status"] == "ok"
