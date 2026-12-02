"""Unit tests for Paladio Itinerary v2 Trip Frame and Submodular Selection."""

from datetime import date

import pytest
from app.engine.candidate_pool import CandidatePoi, build_candidate_pool
from app.engine.selection import (
    SelectionReasonCode,
    select_trip_pois,
)
from app.engine.trip_frame import (
    DayFrame,
    TripFrame,
    build_trip_frame,
    eur_to_usd,
    usd_to_eur,
)
from app.schemas.itinerary import (
    BookingAnchors,
    FlightSegment,
    NodeConstraint,
    TravelConstraints,
)
from app.schemas.user import PacePreference


def test_currency_conversion():
    """Verify FX conversion with custom rate and dynamic live rate."""
    assert usd_to_eur(100.0, rate=0.92) == 92.0
    assert eur_to_usd(92.0, rate=1.0 / 0.92) == 100.0
    # Test dynamic live rate
    live_eur = usd_to_eur(100.0)
    assert 50.0 < live_eur < 150.0


def test_build_trip_frame_balanced():
    """Verify trip frame calculation for a balanced 3-day trip."""
    tc = TravelConstraints(
        destination_city="Paris",
        pace=PacePreference.BALANCED,
        budget=1200.0,
        currency="USD",
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 3),
    )
    tf = build_trip_frame(tc, city_center=(48.8566, 2.3522))
    assert tf.city == "Paris"
    assert len(tf.days) == 3
    # Arrival: 2, Middle: 3, Departure: 2 -> Total = 7
    assert tf.total_anchor_slots == 7
    assert (
        tf.max_tier1_slots == 5
    )  # Dynamic duration curve allows up to 80% Tier 1 on short trips
    assert tf.total_budget_eur == usd_to_eur(1200.0)
    assert tf.days[0].is_arrival_day is True
    assert tf.days[1].is_arrival_day is False
    assert tf.days[2].is_departure_day is True


def test_build_trip_frame_flight_shrinkage():
    """Verify flight buffers shrink arrival and departure windows."""
    anchors = BookingAnchors(
        outbound_flight=FlightSegment(
            origin_iata="JFK",
            destination_iata="CDG",
            departure_time="2026-10-01T06:00:00",
            arrival_time="2026-10-01T13:00:00",  # 13:00 = 780m
        ),
        return_flight=FlightSegment(
            origin_iata="CDG",
            destination_iata="JFK",
            departure_time="2026-10-03T17:00:00",  # 17:00 = 1020m
        ),
    )
    tc = TravelConstraints(
        destination_city="Paris",
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 3),
        booking_anchors=anchors,
    )
    tf = build_trip_frame(tc, city_center=(48.8566, 2.3522))
    # Arrival: 780m + 120m buffer = 900m (15:00)
    assert tf.days[0].start_time_mins == 900
    # Departure: 1020m - 180m buffer = 840m (14:00)
    assert tf.days[2].end_time_mins == 840


def test_submodular_selection_forced_user_mandatory():
    """Verify user mandatory POIs are forced into the selection with typed reason code."""
    day = DayFrame(day_index=0, max_anchors=3, target_active_mins=360)
    tf = TripFrame(
        city="Paris",
        days=[day],
        total_anchor_slots=3,
        max_tier1_slots=2,
    )

    cands = [
        CandidatePoi(
            id="p1",
            name="Ordinary Park",
            city="Paris",
            tier=3,
            is_mandatory=True,
            duration_mins=60,
            taste_score=30.0,
        ),
        CandidatePoi(
            id="p2",
            name="Iconic Tower",
            city="Paris",
            tier=1,
            iconicity_score=0.95,
            duration_mins=90,
            taste_score=95.0,
        ),
    ]

    res = select_trip_pois(cands, tf)
    selected_ids = [s.poi.id for s in res.selected_pois]
    assert "p1" in selected_ids
    p1_sel = next(s for s in res.selected_pois if s.poi.id == "p1")
    assert p1_sel.reason_code == SelectionReasonCode.SELECTED_USER_MANDATORY


def test_submodular_selection_diversity_penalty():
    """Verify category penalty prevents filling slots with identical categories."""
    day = DayFrame(day_index=0, max_anchors=3, target_active_mins=360)
    tf = TripFrame(
        city="Paris",
        days=[day],
        total_anchor_slots=3,
        max_tier1_slots=1,
    )

    cands = [
        CandidatePoi(
            id="m1",
            name="Museum A",
            city="Paris",
            tier=2,
            category_id=0,
            taxonomy_category="art_culture",
            taste_score=80.0,
            duration_mins=60,
        ),
        CandidatePoi(
            id="m2",
            name="Museum B",
            city="Paris",
            tier=2,
            category_id=0,
            taxonomy_category="art_culture",
            taste_score=78.0,
            duration_mins=60,
        ),
        CandidatePoi(
            id="m3",
            name="Museum C",
            city="Paris",
            tier=2,
            category_id=0,
            taxonomy_category="art_culture",
            taste_score=76.0,
            duration_mins=60,
        ),
        CandidatePoi(
            id="v1",
            name="Panoramic Viewpoint",
            city="Paris",
            tier=2,
            category_id=7,
            taxonomy_category="scenic_views",
            taste_score=72.0,
            duration_mins=45,
        ),
    ]

    res = select_trip_pois(cands, tf)
    categories = [s.poi.taxonomy_category for s in res.selected_pois]
    # Viewpoint must be chosen over the 3rd museum due to category diversity penalty
    assert "scenic_views" in categories


def test_submodular_selection_visit_mode_downgrade():
    """Verify visit mode is downgraded to quick when time budget is tight before dropping."""
    day = DayFrame(day_index=0, max_anchors=3, target_active_mins=100)
    tf = TripFrame(
        city="Paris",
        days=[day],
        total_anchor_slots=2,
        max_tier1_slots=1,
    )

    cands = [
        CandidatePoi(
            id="p1",
            name="First Place",
            city="Paris",
            tier=2,
            duration_mins=60,
            taste_score=90.0,
        ),
        CandidatePoi(
            id="p2",
            name="Grand Landmark",
            city="Paris",
            tier=2,
            duration_mins=90,  # 60 + 90 = 150 > 100 limit, but 60 + 30 = 90 <= 100!
            visit_mode="full",
            taste_score=85.0,
        ),
    ]

    res = select_trip_pois(cands, tf)
    assert len(res.selected_pois) == 2
    p2_sel = next(s for s in res.selected_pois if s.poi.id == "p2")
    assert p2_sel.visit_mode == "quick"
    assert p2_sel.reason_code == SelectionReasonCode.DOWNGRADED_VISIT_MODE_TIME_BUDGET


def test_submodular_selection_dropped_reasons():
    """Verify all unselected candidates receive a typed reason code and description."""
    day = DayFrame(day_index=0, max_anchors=1, target_active_mins=60)
    tf = TripFrame(
        city="Paris",
        days=[day],
        total_anchor_slots=1,
        max_tier1_slots=1,
    )

    cands = [
        CandidatePoi(
            id="p1",
            name="Winner POI",
            city="Paris",
            tier=1,
            iconicity_score=0.98,
            duration_mins=60,
            taste_score=95.0,
        ),
        CandidatePoi(
            id="p2",
            name="Loser POI",
            city="Paris",
            tier=4,
            duration_mins=60,
            taste_score=15.0,
        ),
    ]

    res = select_trip_pois(cands, tf)
    assert len(res.selected_pois) == 1
    assert len(res.dropped_pois) == 1
    dropped = res.dropped_pois[0]
    assert dropped.poi.id == "p2"
    assert dropped.reason_code == SelectionReasonCode.DROPPED_LOW_TASTE_AND_TIER
    assert len(dropped.explanation) > 0


@pytest.mark.asyncio
async def test_candidate_pool_builder_unit():
    """Verify build_candidate_pool combines tiered POIs, semantics, and mandatories."""
    from unittest.mock import AsyncMock

    from app.domain.entities.poi import Poi
    from app.domain.interfaces.poi_repository import IPoiRepository

    mock_repo = AsyncMock(spec=IPoiRepository)
    mock_repo.find_tiered_pois.return_value = [
        Poi(
            id="t1",
            city="Paris",
            name="Tier 1 Icon",
            category="attraction",
            tier=1,
            iconicity_score=0.95,
        ),
        Poi(
            id="t2",
            city="Paris",
            name="Tier 2 Anchor",
            category="attraction",
            tier=2,
            iconicity_score=0.75,
        ),
    ]
    mock_repo.find_semantic_candidates.return_value = [
        (
            Poi(
                id="s1",
                city="Paris",
                name="Semantic Hit",
                category="attraction",
                tier=3,
            ),
            0.88,
        )
    ]

    tc = TravelConstraints(
        destination_city="Paris",
        nodes=[NodeConstraint(poi_id="t1", mandatory=True)],
    )

    user_vec = [0.1] * 768
    pool = await build_candidate_pool(
        "Paris", mock_repo, user_vector=user_vec, constraints=tc
    )
    assert len(pool) == 3
    t1_item = next(p for p in pool if p.id == "t1")
    assert t1_item.is_mandatory is True
    assert t1_item.tier == 1

    s1_item = next(p for p in pool if p.id == "s1")
    assert s1_item.taste_score == 88.0


def test_submodular_selection_drops_poi_closed_on_trip_dates():
    """Verify non-mandatory POI closed on all trip days is dropped."""
    # 2-day trip on Mon (0) and Tue (1)
    day0 = DayFrame(
        day_index=0,
        calendar_date=date(2026, 6, 1),
        max_anchors=2,
        target_active_mins=360,
    )
    day1 = DayFrame(
        day_index=1,
        calendar_date=date(2026, 6, 2),
        max_anchors=2,
        target_active_mins=360,
    )
    tf = TripFrame(
        city="Madrid",
        days=[day0, day1],
        total_anchor_slots=4,
        max_tier1_slots=2,
    )

    cands = [
        # Closed Mon (0) and Tue (1), open only Fri-Sun (4, 5, 6)
        CandidatePoi(
            id="cero",
            name="Andén Cero",
            city="Madrid",
            tier=1,
            iconicity_score=0.9,
            open_time_mins_by_day=[-1, -1, -1, -1, 960, 600, 600],
            close_time_mins_by_day=[-1, -1, -1, -1, 1200, 840, 840],
            duration_mins=60,
            taste_score=85.0,
        ),
        CandidatePoi(
            id="prado",
            name="Museo del Prado",
            city="Madrid",
            tier=1,
            iconicity_score=0.98,
            open_time_mins_by_day=[600] * 7,
            close_time_mins_by_day=[1200] * 7,
            duration_mins=120,
            taste_score=95.0,
        ),
    ]

    res = select_trip_pois(cands, tf)
    selected_ids = [s.poi.id for s in res.selected_pois]
    assert "prado" in selected_ids
    assert "cero" not in selected_ids
    dropped_cero = next(d for d in res.dropped_pois if d.poi.id == "cero")
    assert dropped_cero.reason_code == SelectionReasonCode.DROPPED_CLOSED_ON_TRIP_DATES


def test_submodular_selection_prompt_taste_driven_nightlife_and_views():
    """Verify that when user dislikes museums and requests nightlife/views,

    Tier 1 museum with low taste score is omitted in favor of bars and viewpoints.
    """
    day0 = DayFrame(day_index=0, max_anchors=2, target_active_mins=300)
    day1 = DayFrame(day_index=1, max_anchors=2, target_active_mins=300)
    tf = TripFrame(
        city="Madrid",
        days=[day0, day1],
        total_anchor_slots=4,
        max_tier1_slots=2,
        tag_affinities={"nightlife": 0.95, "scenic_views": 0.90, "art_culture": 0.1},
        travel_tastes=["rooftop", "views", "cocktails"],
    )

    cands = [
        CandidatePoi(
            id="prado_museum",
            name="Museo del Prado",
            city="Madrid",
            tier=1,
            iconicity_score=0.99,
            category_id=0,
            taxonomy_category="art_culture",
            taste_score=32.0,  # Clashes with user's low art_culture affinity
            duration_mins=90,
        ),
        CandidatePoi(
            id="circulo_rooftop",
            name="Círculo de Bellas Artes Rooftop",
            city="Madrid",
            tier=2,
            iconicity_score=0.75,
            category_id=7,
            taxonomy_category="scenic_views",
            taste_score=95.0,
            duration_mins=60,
        ),
        CandidatePoi(
            id="salmon_guru",
            name="Salmon Guru Cocktail Bar",
            city="Madrid",
            tier=2,
            iconicity_score=0.70,
            category_id=5,
            taxonomy_category="nightlife",
            taste_score=92.0,
            duration_mins=60,
        ),
        CandidatePoi(
            id="mirador_palacio",
            name="Mirador del Palacio de Cibeles",
            city="Madrid",
            tier=2,
            iconicity_score=0.68,
            category_id=7,
            taxonomy_category="scenic_views",
            taste_score=90.0,
            duration_mins=45,
        ),
        CandidatePoi(
            id="teatro_kapital",
            name="Teatro Kapital Nightclub",
            city="Madrid",
            tier=3,
            iconicity_score=0.55,
            category_id=5,
            taxonomy_category="nightlife",
            taste_score=85.0,
            duration_mins=60,
        ),
    ]

    res = select_trip_pois(cands, tf)
    selected_ids = [s.poi.id for s in res.selected_pois]

    # The museum MUST NOT be selected despite being Tier 1
    assert "prado_museum" not in selected_ids
    # Selected items must be the nightlife and viewpoints
    assert "circulo_rooftop" in selected_ids
    assert "salmon_guru" in selected_ids
    assert "mirador_palacio" in selected_ids

    # Dropped reason for Prado must explain low taste match
    prado_drop = next(d for d in res.dropped_pois if d.poi.id == "prado_museum")
    assert prado_drop.reason_code == SelectionReasonCode.DROPPED_LOW_TASTE_AND_TIER
    assert "low taste match" in prado_drop.explanation.lower()


def test_compute_taste_score_from_constraints():
    """Verify that compute_taste_score dynamically adjusts scores based on constraints."""
    from app.domain.entities.poi import Poi
    from app.engine.candidate_pool import compute_taste_score

    poi_museum = Poi(
        name="Classical Art Museum",
        city="Paris",
        category="museum",
        tier=1,
        iconicity_score=0.9,
    )
    # Default without constraints
    score_default = compute_taste_score(poi_museum)
    assert score_default > 60.0

    # With low art_culture affinity and high nightlife/views
    tc_nightlife = TravelConstraints(
        destination_city="Paris",
        tag_affinities={"art_culture": 0.1, "nightlife": 0.95, "scenic_views": 0.90},
        travel_tastes=["rooftop", "cocktails"],
    )
    score_low = compute_taste_score(poi_museum, constraints=tc_nightlife)
    assert score_low < 35.0

    # Rooftop bar with nightlife affinity and keyword match
    poi_bar = Poi(
        name="Skyline Rooftop Bar",
        city="Paris",
        category="bar",
        tier=2,
        iconicity_score=0.5,
    )
    score_bar = compute_taste_score(poi_bar, constraints=tc_nightlife)
    assert score_bar > 80.0


def test_poi_to_candidate_preserves_category():
    from app.domain.entities.poi import Poi
    from app.engine.candidate_pool import _is_meal_poi, _poi_to_candidate

    monument = Poi(
        id="tower_london",
        name="Tower of London",
        city="London",
        category="monument",
        tier=1,
    )
    cand = _poi_to_candidate(monument, constraints=None)
    assert cand.category == "monument"

    bakery = Poi(
        id="local_bakery",
        name="Boulangerie Test",
        city="Paris",
        category="bakery",
        tier=2,
    )
    assert _is_meal_poi(bakery) is True


def test_dynamic_tier1_curve_across_durations():
    """Verify that Tier 1 anchor limits scale dynamically with trip duration."""
    city_center = (40.4168, -3.7038)
    tc2 = TravelConstraints(
        destination_city="Madrid",
        pace=PacePreference.BALANCED,
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 2),
    )
    tf2 = build_trip_frame(tc2, city_center=city_center)
    assert tf2.total_anchor_slots == 4
    assert tf2.max_tier1_slots == 4  # 100% on 2-day sprint

    tc4 = TravelConstraints(
        destination_city="Madrid",
        pace=PacePreference.BALANCED,
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 4),
    )
    tf4 = build_trip_frame(tc4, city_center=city_center)
    assert tf4.total_anchor_slots == 10
    assert tf4.max_tier1_slots == 8  # 80% on 4-day highlights

    tc10 = TravelConstraints(
        destination_city="Madrid",
        pace=PacePreference.BALANCED,
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 10),
    )
    tf10 = build_trip_frame(tc10, city_center=city_center)
    assert tf10.max_tier1_slots == int(0.55 * tf10.total_anchor_slots)

    tc_offbeat = TravelConstraints(
        destination_city="Madrid",
        pace=PacePreference.BALANCED,
        start_date=date(2026, 10, 1),
        end_date=date(2026, 10, 4),
        prefers_offbeat=True,
    )
    tf_offbeat = build_trip_frame(tc_offbeat, city_center=city_center)
    assert tf_offbeat.max_tier1_slots == min(
        tf_offbeat.total_anchor_slots,
        max(1, min(3, int(0.35 * tf_offbeat.total_anchor_slots))),
    )


def test_quick_landmarks_do_not_exhaust_heavy_tier1_anchor_slots():
    """Verify that quick waypoints (open-air plazas) do not block heavy Tier 1 anchors."""
    day0 = DayFrame(day_index=0, max_anchors=2, target_active_mins=360)
    day1 = DayFrame(day_index=1, max_anchors=2, target_active_mins=360)
    tf = TripFrame(
        city="Madrid",
        days=[day0, day1],
        total_anchor_slots=4,
        max_tier1_slots=2,
        pace=PacePreference.BALANCED,
    )

    cands = [
        CandidatePoi(
            id="prado",
            name="Museo del Prado",
            city="Madrid",
            tier=1,
            iconicity_score=0.99,
            category_id=0,
            taxonomy_category="art_culture",
            taste_score=85.0,
            duration_mins=120,
            cost_eur=15.0,
            visit_mode="full",
        ),
        CandidatePoi(
            id="palacio_real",
            name="Palacio Real de Madrid",
            city="Madrid",
            tier=1,
            iconicity_score=0.98,
            category_id=1,
            taxonomy_category="history_heritage",
            taste_score=85.0,
            duration_mins=90,
            cost_eur=14.0,
            visit_mode="full",
        ),
        CandidatePoi(
            id="puerta_del_sol",
            name="Puerta del Sol",
            city="Madrid",
            tier=1,
            iconicity_score=0.97,
            category_id=2,
            taxonomy_category="architecture",
            taste_score=80.0,
            duration_mins=25,
            cost_eur=0.0,
            visit_mode="quick",
        ),
        CandidatePoi(
            id="plaza_mayor",
            name="Plaza Mayor",
            city="Madrid",
            tier=1,
            iconicity_score=0.96,
            category_id=2,
            taxonomy_category="architecture",
            taste_score=80.0,
            duration_mins=25,
            cost_eur=0.0,
            visit_mode="quick",
        ),
    ]

    res = select_trip_pois(cands, tf)
    selected_ids = {s.poi.id for s in res.selected_pois}

    assert "prado" in selected_ids
    assert "palacio_real" in selected_ids
    assert "puerta_del_sol" in selected_ids
    assert "plaza_mayor" in selected_ids
