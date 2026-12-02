import logging

from app.agent.prompts import build_trip_digest
from app.db.models import TripModel
from app.domain.schemas.itinerary_document import ItineraryDocument


def _digest(ui_context: dict | None) -> str:
    trip = TripModel(
        id="trip-location-test",
        user_id="user-location-test",
        destination="Tokyo",
        start_date="2026-12-01",
        end_date="2026-12-03",
        itinerary_data={"days": []},
        revision=1,
    )
    return build_trip_digest(
        doc=ItineraryDocument(days=[]), trip=trip, ui_context=ui_context
    )


def test_agent_digest_includes_valid_device_location(caplog):
    with caplog.at_level(logging.INFO):
        digest = _digest(
            {
                "active_tab": "plan",
                "location": {"lat": 35.681236, "lng": 139.767125, "accuracy": 12.4},
            }
        )

    location_lines = [
        line for line in digest.splitlines() if line.startswith("Device location")
    ]
    assert len(location_lines) == 1
    assert "lat=35.68" in location_lines[0]
    assert "lng=139.76" in location_lines[0]
    assert "accuracy=12m" in location_lines[0]
    assert "35.681" not in caplog.text


def test_agent_digest_drops_invalid_device_location():
    invalid_locations = [
        None,
        "35.68,139.76",
        {"lat": 91, "lng": 139.76},
        {"lat": 35.68, "lng": -181},
        {"lat": "not-a-number", "lng": 139.76},
        {"lat": float("nan"), "lng": 139.76},
        {},
    ]

    for location in invalid_locations:
        digest = _digest({"location": location})
        assert "Device location" not in digest
