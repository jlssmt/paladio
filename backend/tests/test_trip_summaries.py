import json

from app.application.trip_summaries import (
    build_recommendation_pool,
    summarize_itinerary,
)


def _synthetic_itinerary() -> dict:
    path = []
    for index in range(12):
        path.append(
            {
                "poi": {
                    "id": f"poi-{index}",
                    "name": f"Waypoint {index}",
                    "city": "Lisbon",
                    "category": "attraction",
                    "description": "Synthetic POI description " * 20,
                    "photo_url": f"https://example.invalid/poi-{index}.jpg",
                    "location": {"latitude": 38.7 + index / 1000, "longitude": -9.1},
                    "geometry": {
                        "type": "LineString",
                        "coordinates": [[0, 0], [1, 1]] * 80,
                    },
                },
                "transit_from_previous": {
                    "mode": "walk",
                    "geometry": [[0, 0], [1, 1]] * 120,
                },
                "arrival_time": "10:00",
                "departure_time": "11:00",
            }
        )
    return {
        "title": "Synthetic Lisbon Loop",
        "destination": "Lisbon",
        "total_trip_cost": 1234.5,
        "photos": ["https://example.invalid/cover.jpg"],
        "travel_constraints": {
            "budget": "1500",
            "currency": "eur",
            "pace": "balanced",
        },
        "days": [
            {
                "day": day,
                "itinerary": {"path": path},
                "zone_candidates": [
                    {
                        "poi": {
                            "id": f"candidate-day-{day}-{i}",
                            "name": f"Day {day} candidate {i}",
                            "category": "museum",
                            "photo_url": "https://example.invalid/candidate.jpg",
                            "scoring": {"taste_match": 0.9 - i / 100},
                        }
                    }
                    for i in range(3)
                ],
            }
            for day in range(1, 5)
        ],
        "candidates": [
            {
                "id": "visited-candidate",
                "name": "Waypoint 0",
                "category": "attraction",
            },
            {
                "id": "hotel-candidate",
                "name": "Synthetic Hotel",
                "category": "hotel",
            },
            {
                "id": "good-candidate",
                "name": "Synthetic Viewpoint",
                "category": "scenic_views",
                "description": "A viewpoint",
                "photo_url": "https://example.invalid/viewpoint.jpg",
                "lat": 38.71,
                "lng": -9.14,
                "scoring": {"taste_match": 0.97},
            },
        ],
    }


def test_summarize_itinerary_keeps_only_dashboard_fields():
    itinerary = _synthetic_itinerary()

    summary = summarize_itinerary(itinerary)

    assert summary["title"] == "Synthetic Lisbon Loop"
    assert summary["waypoints_count"] == 48
    assert summary["total_trip_cost"] == 1234.5
    assert summary["budget_amount"] == 1500.0
    assert summary["budget_currency"] == "EUR"
    assert summary["pace"] == "balanced"
    assert summary["cover_photo"] == "https://example.invalid/cover.jpg"
    assert summary["return_time"] == "11:00"
    assert summary["itinerary_pois"] is None

    payload = json.dumps(summary)
    full_payload = json.dumps(itinerary)
    assert len(payload.encode()) * 5 < len(full_payload.encode())


def test_summary_counts_legacy_list_shaped_itinerary():
    summary = summarize_itinerary(
        [{"poi": {"id": "one", "name": "One"}}, {"poi": {"id": "two", "name": "Two"}}],
        fallback_title="Legacy Trip",
    )

    assert summary["waypoints_count"] == 2
    assert summary["title"] == "Legacy Trip"


def test_summary_can_include_scheduled_pois_on_demand():
    summary = summarize_itinerary(_synthetic_itinerary(), include_itinerary_pois=True)

    assert summary["itinerary_pois"] is not None
    assert len(summary["itinerary_pois"]) == 12
    assert summary["itinerary_pois"][0]["id"] == "poi-0"
    assert summary["itinerary_pois"][0]["lat"] == 38.7
    assert "transit_from_previous" not in json.dumps(summary)


def test_recommendation_pool_excludes_visited_and_transit_categories():
    visited, recommendations = build_recommendation_pool(
        [("trip-1", "Lisbon", _synthetic_itinerary())]
    )

    names = {poi["name"] for poi in recommendations}
    assert "Waypoint 0" not in names
    assert "Synthetic Hotel" not in names
    assert "Synthetic Viewpoint" in names
    assert "poi-0" in visited
    assert "waypoint 0" in visited
    assert recommendations[0]["taste_match"] == 0.97
    assert recommendations[0]["trip_id"] == "trip-1"
