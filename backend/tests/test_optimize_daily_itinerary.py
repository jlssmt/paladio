from datetime import date

import pytest
from app.schemas.itinerary import NodeConstraint, TravelConstraints
from app.use_cases.optimize_daily_itinerary import OptimizeDailyItineraryUseCase


@pytest.fixture
def sample_constraints():
    return TravelConstraints(
        origin_city="NYC",
        destination_city="Paris",
        start_date=date(2026, 1, 1),
        end_date=date(2026, 1, 2),
        budget=1000.0,
        currency="USD",
        nodes=[NodeConstraint(poi_id="Louvre")],
    )


@pytest.fixture
def sample_flights():
    outbound = {"price": 100.0, "arrival_time": "10:00"}
    return_flight = {"price": 100.0, "departure_time": "18:00"}
    return outbound, return_flight


@pytest.fixture
def sample_pois_data():
    return [
        {
            "name": "Hotel Paris",
            "category": "HOTEL",
            "city": "Paris",
            "cost_eur": 50.0,
            "duration_mins": 10,
            "open_time_mins_by_day": [0] * 7,
            "close_time_mins_by_day": [1440] * 7,
            "location": {"latitude": 48.8566, "longitude": 2.3522},
            "poi_id": "hotel1",
        },
        {
            "name": "CDG Airport",
            "category": "AIRPORT",
            "city": "Paris",
            "cost_eur": 0.0,
            "duration_mins": 60,
            "open_time_mins_by_day": [0] * 7,
            "close_time_mins_by_day": [1440] * 7,
            "location": {"latitude": 49.0097, "longitude": 2.5479},
            "poi_id": "airport1",
        },
        {
            "name": "Louvre",
            "category": "ATTRACTION",
            "city": "Paris",
            "cost_eur": 20.0,
            "open_time_mins_by_day": [540] * 7,
            "close_time_mins_by_day": [1260] * 7,
            "duration_mins": 120,
            "is_mandatory": True,
            "tier": 1,
            "iconicity_score": 1.0,
            "location": {"latitude": 48.8606, "longitude": 2.3376},
            "poi_id": "Louvre",
        },
        {
            "name": "Bistrot du Louvre",
            "category": "RESTAURANT",
            "city": "Paris",
            "cost_eur": 18.0,
            "open_time_mins_by_day": [720] * 7,
            "close_time_mins_by_day": [1380] * 7,
            "duration_mins": 60,
            "location": {"latitude": 48.8610, "longitude": 2.3380},
            "poi_id": "bistrot1",
        },
    ]


def _fast_matrix(pois, city):
    n = len(pois)
    return [
        [{"duration_mins": 10, "cost_eur": 2.0} for _ in range(n)] for _ in range(n)
    ]


@pytest.mark.asyncio
async def test_optimize_multi_day(sample_constraints, sample_flights, sample_pois_data):
    use_case = OptimizeDailyItineraryUseCase(transit_matrix_fn=_fast_matrix)
    outbound, return_flight = sample_flights

    result = await use_case.execute(
        sample_constraints, [sample_pois_data], outbound, return_flight
    )

    assert "days" in result
    assert len(result["days"]) == 2
    assert result["days"][0]["day"] == 1
    assert result["days"][0]["flight_info"]["direction"] == "arrival"
    assert "itinerary" in result["days"][0]
    assert "metadata" in result
    assert result["metadata"]["engine"] == "paladio_core_cpp20"


@pytest.mark.asyncio
async def test_optimize_handles_missing_flights_gracefully(
    sample_constraints, sample_pois_data
):
    use_case = OptimizeDailyItineraryUseCase(transit_matrix_fn=_fast_matrix)

    result = await use_case.execute(sample_constraints, [sample_pois_data], None, None)

    assert "days" in result
    assert len(result["days"]) == 2
    assert result["total_trip_cost"] >= 0.0


@pytest.mark.asyncio
async def test_optimize_with_hotel_depot(sample_constraints, sample_pois_data):
    use_case = OptimizeDailyItineraryUseCase(transit_matrix_fn=_fast_matrix)

    result = await use_case.execute(sample_constraints, [sample_pois_data], None, None)

    # Hotel Paris should be recognized as depot
    day1_itin = result["days"][0]["itinerary"]
    path = day1_itin.get("path", [])
    assert len(path) > 0
    # First node should be the hotel
    assert "Hotel Paris" in path[0]["poi"]["name"]
    assert path[0]["poi"]["category"] == "HOTEL"


@pytest.mark.asyncio
async def test_airport_splicing_dwell_and_transit_accounting(
    sample_constraints, sample_flights, sample_pois_data
):
    use_case = OptimizeDailyItineraryUseCase(transit_matrix_fn=_fast_matrix)
    outbound, return_flight = sample_flights

    result = await use_case.execute(
        sample_constraints, [sample_pois_data], outbound, return_flight
    )

    days = result["days"]
    assert len(days) == 2

    # Day 1 Arrival flight & airport
    day1_path = days[0]["itinerary"]["path"]
    assert day1_path[0]["poi"]["category"] == "AIRPORT"
    assert day1_path[0]["scheduled_start"] == "10:00"
    assert day1_path[0]["scheduled_end"] == "11:00"

    # Day 2 Departure flight & airport
    day2_path = days[1]["itinerary"]["path"]
    assert day2_path[-1]["poi"]["category"] == "AIRPORT"
    assert day2_path[-1]["scheduled_end"] == "18:00"
    assert day2_path[-1]["scheduled_start"] == "16:00"


@pytest.mark.asyncio
async def test_legacy_single_day_removed():
    use_case = OptimizeDailyItineraryUseCase()
    # Confirm legacy v1 private method is removed
    assert not hasattr(use_case, "_optimize_single_day")


@pytest.mark.asyncio
async def test_gtfs_trigger_failure_does_not_abort_optimization(
    sample_constraints, sample_pois_data
):
    """Ensure that any failure in async_trigger_city_gtfs_download_if_needed does not crash optimization."""
    from unittest.mock import patch, AsyncMock

    use_case = OptimizeDailyItineraryUseCase(
        transit_matrix_fn=lambda p, c: [
            [{"duration_mins": 5, "cost_eur": 0.0} for _ in p] for _ in p
        ]
    )

    with patch(
        "app.tasks.async_trigger_city_gtfs_download_if_needed",
        new_callable=AsyncMock,
        side_effect=TypeError("cannot unpack non-iterable bool object"),
    ):
        result = await use_case.execute(
            sample_constraints, [sample_pois_data], None, None
        )
        assert result is not None
        assert "days" in result
        assert len(result["days"]) > 0


@pytest.mark.asyncio
async def test_generated_itinerary_respects_airport_times_and_hotel_checkin_checkout(
    sample_pois_data,
):
    from unittest.mock import AsyncMock, patch

    from app.adapters.repositories.in_memory_poi_repository import InMemoryPoiRepository
    from app.schemas.itinerary import BookingAnchors, FlightSegment, HotelAnchor

    constraints = TravelConstraints(
        origin_city="Madrid",
        destination_city="Paris",
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 3),
        budget=1500.0,
        currency="USD",
        nodes=[NodeConstraint(poi_id="Louvre")],
        booking_anchors=BookingAnchors(
            outbound_flight=FlightSegment(
                origin_iata="MAD",
                destination_iata="CDG",
                departure_time="2026-12-01 07:30",
                arrival_time="2026-12-01 09:30",
                direction="arrival",
            ),
            return_flight=FlightSegment(
                origin_iata="CDG",
                destination_iata="MAD",
                departure_time="2026-12-03 19:00",
                direction="departure",
            ),
            hotel=HotelAnchor(
                name="Hotel Paris",
                city="Paris",
                lat=48.8566,
                lng=2.3522,
                check_in_date="2026-12-01",
                check_in_time="16:00",
                check_out_date="2026-12-03",
                check_out_time="08:00",
            ),
        ),
    )

    non_depot_pois = [
        p for p in sample_pois_data if p.get("category") not in ("HOTEL", "AIRPORT")
    ]
    use_case = OptimizeDailyItineraryUseCase(
        poi_repo=InMemoryPoiRepository(non_depot_pois, city="Paris"),
        transit_matrix_fn=_fast_matrix,
    )
    with (
        patch(
            "app.tasks.async_trigger_city_gtfs_download_if_needed",
            new_callable=AsyncMock,
        ),
        patch(
            "app.services.gtfs_route_service.get_gtfs_route_finder",
            return_value=None,
        ),
    ):
        result = await use_case.execute(constraints, [sample_pois_data])

    days = result["days"]
    assert len(days) == 3

    # Day 1: First stop is Airport (at 09:30), last stop is Hotel (>= 16:00 check-in)
    d1_path = days[0]["itinerary"]["path"]
    assert d1_path[0]["poi"]["category"] == "AIRPORT"
    assert d1_path[0]["scheduled_start"] == "09:30"
    assert d1_path[-1]["poi"]["category"] == "HOTEL"
    assert d1_path[-1]["scheduled_start"] >= "16:00"

    # Day 2: First stop is Hotel, last stop is Hotel
    d2_path = days[1]["itinerary"]["path"]
    assert d2_path[0]["poi"]["category"] == "HOTEL"
    assert d2_path[-1]["poi"]["category"] == "HOTEL"

    # Day 3: First stop is Hotel (<= 08:00 check-out), last stop is Airport (ends 19:00)
    d3_path = days[2]["itinerary"]["path"]
    assert d3_path[0]["poi"]["category"] == "HOTEL"
    assert d3_path[0]["scheduled_start"] <= "08:00"
    assert d3_path[-1]["poi"]["category"] == "AIRPORT"
    assert d3_path[-1]["scheduled_end"] == "19:00"
    assert d3_path[-1]["scheduled_start"] == "17:00"


@pytest.mark.asyncio
async def test_solve_day_never_returns_empty_path_under_tight_deadlines(
    sample_pois_data,
):
    """If C++ solve returns empty path under tight meal/idle constraints, fallback keeps Hotel Start/End."""
    from unittest.mock import AsyncMock, MagicMock, patch

    from app.adapters.repositories.in_memory_poi_repository import InMemoryPoiRepository
    from app.schemas.itinerary import BookingAnchors, FlightSegment, HotelAnchor

    constraints = TravelConstraints(
        origin_city="Madrid",
        destination_city="Paris",
        start_date=date(2026, 12, 1),
        end_date=date(2026, 12, 3),
        budget=1500.0,
        currency="USD",
        booking_anchors=BookingAnchors(
            outbound_flight=FlightSegment(
                origin_iata="MAD",
                destination_iata="CDG",
                departure_time="2026-12-01 09:00",
                arrival_time="2026-12-01 09:00",
                direction="arrival",
            ),
            return_flight=FlightSegment(
                origin_iata="CDG",
                destination_iata="MAD",
                departure_time="2026-12-03 20:00",
                direction="departure",
            ),
            hotel=HotelAnchor(
                name="Hotel Paris",
                city="Paris",
                lat=48.8566,
                lng=2.3522,
                check_in_date="2026-12-01",
                check_in_time="15:00",
                check_out_date="2026-12-03",
                check_out_time="11:00",
            ),
        ),
    )

    non_depot_pois = [
        p for p in sample_pois_data if p.get("category") not in ("HOTEL", "AIRPORT")
    ]
    use_case = OptimizeDailyItineraryUseCase(
        poi_repo=InMemoryPoiRepository(non_depot_pois, city="Paris"),
        transit_matrix_fn=_fast_matrix,
    )

    empty_res = MagicMock()
    empty_res.path = []
    empty_res.arrival_times = []
    empty_res.total_score = 0.0
    empty_res.total_cost = 0.0
    empty_res.total_time = 0
    empty_res.nodes_expanded = 9
    empty_res.timed_out = False

    with (
        patch(
            "app.tasks.async_trigger_city_gtfs_download_if_needed",
            new_callable=AsyncMock,
        ),
        patch(
            "app.services.gtfs_route_service.get_gtfs_route_finder",
            return_value=None,
        ),
        patch(
            "app.engine.solver.paladio_core.optimize_itinerary",
            return_value=empty_res,
        ),
    ):
        result = await use_case.execute(constraints, [sample_pois_data])

    days = result["days"]
    assert len(days) == 3
    # Day 2 must still have Hotel Start and Hotel End instead of an empty path
    d2_path = days[1]["itinerary"]["path"]
    assert len(d2_path) >= 2
    assert d2_path[0]["poi"]["category"] == "HOTEL"
    assert d2_path[-1]["poi"]["category"] == "HOTEL"
