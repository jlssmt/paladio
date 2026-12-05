"""Regression tests for explicit local stop times in agent itinerary edits."""

import uuid
from unittest.mock import AsyncMock

import pytest
from app.application.trip_editing.itinerary_editor import ItineraryEditor
from app.application.trip_editing.recompute import RecomputeService
from app.application.trip_editing.time_utils import (
    effective_transit_minutes,
    parse_explicit_clock_minutes,
    parse_legacy_clock_minutes,
)
from app.db.models import TripModel
from app.domain.schemas.itinerary_document import ItineraryDocument
from app.mcp import with_user_context
from app.mcp.tools import add_stop, set_stop_time
from sqlalchemy.ext.asyncio import AsyncSession


def _doc_with_day(path: list[dict]) -> ItineraryDocument:
    doc, _ = ItineraryDocument.from_dict(
        {"days": [{"day": 1, "itinerary": {"path": path}}]}
    )
    return doc


def _offline_walking_legs(monkeypatch) -> None:
    monkeypatch.setattr(
        "app.application.trip_editing.recompute.ensure_walking_legs_populated",
        AsyncMock(side_effect=RuntimeError("offline synthetic test")),
    )


def test_parse_explicit_clock_minutes_is_strict():
    assert parse_explicit_clock_minutes("07:25") == 445
    assert parse_explicit_clock_minutes(445) == 445
    assert parse_explicit_clock_minutes(445.0) == 445
    for bad in (
        "08:90",
        "09:00:junk",
        "-1:30",
        "1.5:00",
        "24:00",
        "not a time",
        float("nan"),
        float("inf"),
        True,
        1440,
        -1,
    ):
        assert parse_explicit_clock_minutes(bad) is None


def test_parse_legacy_clock_minutes_keeps_existing_policy():
    assert parse_legacy_clock_minutes("08:90") == 570
    assert parse_legacy_clock_minutes("sunrise") == 390
    assert parse_legacy_clock_minutes("24:00") == 1440
    assert parse_legacy_clock_minutes("17:45:00") == 1065
    assert parse_legacy_clock_minutes("not a time") is None
    assert parse_legacy_clock_minutes("0") is None


def test_effective_transit_handles_invalid_legacy_values():
    assert effective_transit_minutes(None) == 15
    assert effective_transit_minutes({"duration_minutes": 0}) == 15
    assert effective_transit_minutes({"duration_minutes": float("inf")}) == 15
    assert effective_transit_minutes({"duration_minutes": float("nan")}) == 15
    assert effective_transit_minutes({"duration_minutes": "junk"}) == 15
    assert effective_transit_minutes({"duration_minutes": 20}) == 20


@pytest.mark.asyncio
async def test_cascade_preserves_early_explicit_add_and_flexible_default(
    monkeypatch,
):
    _offline_walking_legs(monkeypatch)
    doc = _doc_with_day(
        [
            {
                "stop_id": "gallery",
                "poi": {"name": "Fictional Gallery"},
                "duration": 60,
            }
        ]
    )

    change_set, early = ItineraryEditor.add_stop(
        doc,
        day=1,
        poi={"name": "Harbor Sketch Walk"},
        duration_mins=30,
        scheduled_start="07:25",
        insert_index=0,
    )
    assert change_set.ok is True
    assert early.is_locked is True
    assert early.stop_id in doc.days[0].locked_stops

    warnings = await RecomputeService.cascade_day(doc, 1, "Synthetic City")
    assert warnings == []

    assert early.scheduled_start == "07:25"
    assert early.scheduled_end == "07:55"
    # The unlocked gallery remains flexible and is not clamped to the 09:00 default.
    gallery = doc.days[0].itinerary.path[1]
    assert gallery.scheduled_start == "08:10"
    assert gallery.scheduled_end == "09:10"
    assert gallery.is_locked is not True


@pytest.mark.asyncio
async def test_cascade_preserves_explicit_end_duration_and_protected_anchor(
    monkeypatch,
):
    _offline_walking_legs(monkeypatch)
    doc = _doc_with_day(
        [
            {
                "stop_id": "anchor",
                "poi": {"name": "Protected Harbor Anchor"},
                "duration": 60,
                "scheduled_start": "09:00",
                "scheduled_end": "10:00",
                "is_locked": True,
            },
            {
                "stop_id": "gallery",
                "poi": {"name": "Fictional Gallery"},
                "duration": 60,
                "scheduled_start": "10:15",
                "scheduled_end": "11:15",
            },
        ]
    )

    change_set = ItineraryEditor.set_stop_time(
        doc,
        stop_id="gallery",
        scheduled_start="14:35",
        scheduled_end="16:00",
    )
    assert change_set.ok is True
    assert doc.find_stop("gallery")[2].duration == 85

    warnings = await RecomputeService.cascade_day(doc, 1, "Synthetic City")
    assert warnings == []

    anchor = doc.find_stop("anchor")[2]
    gallery = doc.find_stop("gallery")[2]
    assert anchor.scheduled_start == "09:00"
    assert anchor.scheduled_end == "10:00"
    assert gallery.scheduled_start == "14:35"
    assert gallery.scheduled_end == "16:00"
    assert gallery.duration == 85


@pytest.mark.asyncio
async def test_set_stop_duration_wins_over_stale_explicit_end(monkeypatch):
    _offline_walking_legs(monkeypatch)
    doc = _doc_with_day(
        [
            {
                "stop_id": "gallery",
                "poi": {"name": "Fictional Gallery"},
                "duration": 60,
                "scheduled_start": "14:35",
                "scheduled_end": "16:00",
                "is_locked": True,
            }
        ]
    )

    ItineraryEditor.set_stop_duration(doc, stop_id="gallery", duration_mins=45)
    await RecomputeService.cascade_day(doc, 1, "Synthetic City")

    gallery = doc.find_stop("gallery")[2]
    assert gallery.scheduled_start == "14:35"
    assert gallery.scheduled_end == "15:20"
    assert gallery.duration == 45


@pytest.mark.asyncio
async def test_cascade_does_not_rewind_after_legacy_conflict(monkeypatch):
    _offline_walking_legs(monkeypatch)
    doc = _doc_with_day(
        [
            {
                "stop_id": "first",
                "poi": {"name": "First Fixed Stop"},
                "duration": 60,
                "scheduled_start": "14:35",
                "is_locked": True,
            },
            {
                "stop_id": "second",
                "poi": {"name": "Second Fixed Stop"},
                "duration": 60,
                "scheduled_start": "07:25",
                "scheduled_end": "09:00",
                "is_locked": True,
            },
            {
                "stop_id": "flexible",
                "poi": {"name": "Later Flexible Stop"},
                "duration": 30,
            },
        ]
    )

    warnings = await RecomputeService.cascade_day(doc, 1, "Synthetic City")

    first = doc.find_stop("first")[2]
    second = doc.find_stop("second")[2]
    flexible = doc.find_stop("flexible")[2]
    assert first.scheduled_start == "14:35"
    assert first.scheduled_end == "15:35"
    assert second.scheduled_start == "07:25"
    # Stale explicit end does not override the actual duration.
    assert second.scheduled_end == "08:25"
    # The chain stays at the later real commitment instead of rewinding.
    assert flexible.scheduled_start == "16:05"
    assert flexible.scheduled_end == "16:35"
    assert [w.stop_id for w in warnings] == ["second"]
    assert warnings[0].code == "SCHEDULE_OVERLAP"


@pytest.mark.asyncio
async def test_flexible_stop_still_autoschedules(monkeypatch):
    _offline_walking_legs(monkeypatch)
    doc = _doc_with_day(
        [
            {
                "stop_id": "flexible",
                "poi": {"name": "Flexible Stop"},
                "duration": 45,
            }
        ]
    )

    await RecomputeService.cascade_day(doc, 1, "Synthetic City")

    flexible = doc.find_stop("flexible")[2]
    assert flexible.scheduled_start == "09:00"
    assert flexible.scheduled_end == "09:45"
    assert flexible.is_locked is not True


@pytest.mark.asyncio
async def test_add_stop_tool_persists_requested_time_and_chronological_order(
    db_session: AsyncSession, monkeypatch
):
    _offline_walking_legs(monkeypatch)
    trip_id = f"trip_explicit_times_{uuid.uuid4().hex[:8]}"
    db_session.add(
        TripModel(
            id=trip_id,
            user_id=None,
            destination="Synthetic City",
            start_date="2026-11-01",
            end_date="2026-11-02",
            itinerary_data={
                "days": [
                    {
                        "day": 1,
                        "itinerary": {
                            "path": [
                                {
                                    "stop_id": "gallery",
                                    "poi": {"name": "Fictional Gallery"},
                                    "duration": 60,
                                    "scheduled_start": "09:00",
                                    "scheduled_end": "10:00",
                                    "is_locked": True,
                                },
                                {
                                    "stop_id": "lunch",
                                    "poi": {"name": "Synthetic Lunch"},
                                    "duration": 60,
                                    "scheduled_start": "13:00",
                                    "scheduled_end": "14:00",
                                    "is_locked": True,
                                },
                            ]
                        },
                    }
                ]
            },
            revision=0,
        )
    )
    await db_session.commit()

    async with with_user_context(user=None, session=db_session):
        for bad in (
            "08:90",
            "09:00:junk",
            "-1:30",
            "1.5:00",
            float("nan"),
            float("inf"),
        ):
            bad_add = await add_stop(
                trip_id=trip_id,
                day=1,
                name="Invalid Time Stop",
                lat=40.0,
                lon=-3.0,
                scheduled_start=bad,
            )
            assert bad_add.ok is False

        bad_set = await set_stop_time(
            trip_id=trip_id, stop_id="gallery", scheduled_start="08:90"
        )
        assert bad_set.ok is False
        equal_end = await set_stop_time(
            trip_id=trip_id,
            stop_id="gallery",
            scheduled_start="10:00",
            scheduled_end="10:00",
        )
        assert equal_end.ok is False

        add_res = await add_stop(
            trip_id=trip_id,
            day=1,
            name="Harbor Sketch Walk",
            lat=40.0,
            lon=-3.0,
            duration_mins=30,
            scheduled_start="07:25",
        )
        assert add_res.ok is True
        assert "07:25-07:55" in add_res.summary
        assert "Conflict:" not in add_res.summary

        set_res = await set_stop_time(
            trip_id=trip_id,
            stop_id="lunch",
            scheduled_start="14:35",
            scheduled_end="16:00",
        )
        assert set_res.ok is True
        assert "14:35-16:00" in set_res.summary
        assert "Conflict:" not in set_res.summary

        later_flexible = await add_stop(
            trip_id=trip_id,
            day=1,
            name="Evening Sketch Walk",
            lat=40.0,
            lon=-3.0,
            duration_mins=30,
        )
        assert later_flexible.ok is True

    trip = await db_session.get(TripModel, trip_id)
    await db_session.refresh(trip)
    path = trip.itinerary_data["days"][0]["itinerary"]["path"]

    assert [s["poi"]["name"] for s in path] == [
        "Harbor Sketch Walk",
        "Fictional Gallery",
        "Synthetic Lunch",
        "Evening Sketch Walk",
    ]
    assert path[0]["scheduled_start"] == "07:25"
    assert path[0]["scheduled_end"] == "07:55"
    assert path[0]["is_locked"] is True
    assert path[1]["scheduled_start"] == "09:00"
    assert path[1]["scheduled_end"] == "10:00"
    assert path[2]["scheduled_start"] == "14:35"
    assert path[2]["scheduled_end"] == "16:00"
    assert path[2]["duration"] == 85
    assert path[3]["scheduled_start"] == "16:15"
    assert path[3]["scheduled_end"] == "16:45"


@pytest.mark.asyncio
async def test_add_stop_tool_reports_overlap_through_flexible_stop(
    db_session: AsyncSession, monkeypatch
):
    _offline_walking_legs(monkeypatch)
    trip_id = f"trip_flexible_overlap_{uuid.uuid4().hex[:8]}"
    db_session.add(
        TripModel(
            id=trip_id,
            user_id=None,
            destination="Synthetic City",
            start_date="2026-11-01",
            end_date="2026-11-02",
            itinerary_data={
                "days": [
                    {
                        "day": 1,
                        "itinerary": {
                            "path": [
                                {
                                    "stop_id": "morning",
                                    "poi": {"name": "Morning Walk"},
                                    "duration": 60,
                                    "scheduled_start": "09:00",
                                    "scheduled_end": "10:00",
                                },
                                {
                                    "stop_id": "gallery",
                                    "poi": {"name": "Fictional Gallery"},
                                    "duration": 60,
                                    "scheduled_start": "10:45",
                                    "scheduled_end": "11:45",
                                    "is_locked": True,
                                },
                                {
                                    "stop_id": "evening",
                                    "poi": {"name": "Evening Walk"},
                                    "duration": 30,
                                },
                            ]
                        },
                    }
                ]
            },
            revision=0,
        )
    )
    await db_session.commit()

    async with with_user_context(user=None, session=db_session):
        add_res = await add_stop(
            trip_id=trip_id,
            day=1,
            name="Harbor Sketch Walk",
            lat=40.0,
            lon=-3.0,
            duration_mins=180,
            scheduled_start="07:25",
        )

    assert add_res.ok is True
    assert "07:25-10:25" in add_res.summary
    assert "Conflict:" in add_res.summary
    assert "pinned at 10:45" in add_res.summary
    assert "reaches 11:55" in add_res.summary

    trip = await db_session.get(TripModel, trip_id)
    await db_session.refresh(trip)
    path = trip.itinerary_data["days"][0]["itinerary"]["path"]
    assert [s["poi"]["name"] for s in path] == [
        "Harbor Sketch Walk",
        "Morning Walk",
        "Fictional Gallery",
        "Evening Walk",
    ]
    assert path[0]["scheduled_start"] == "07:25"
    assert path[0]["scheduled_end"] == "10:25"
    assert path[1]["scheduled_start"] == "10:40"
    assert path[1]["scheduled_end"] == "11:40"
    assert path[2]["scheduled_start"] == "10:45"
    assert path[2]["scheduled_end"] == "11:45"
    assert path[3]["scheduled_start"] == "12:10"
    assert path[3]["scheduled_end"] == "12:40"

    overlaps = [
        w for w in add_res.change_set["warnings"] if w["code"] == "SCHEDULE_OVERLAP"
    ]
    assert len(overlaps) == 1
    assert overlaps[0]["stop_id"] == "gallery"


@pytest.mark.asyncio
async def test_set_stop_time_tool_reports_overlap_with_actual_time(
    db_session: AsyncSession, monkeypatch
):
    _offline_walking_legs(monkeypatch)
    trip_id = f"trip_set_overlap_{uuid.uuid4().hex[:8]}"
    db_session.add(
        TripModel(
            id=trip_id,
            user_id=None,
            destination="Synthetic City",
            start_date="2026-11-01",
            end_date="2026-11-02",
            itinerary_data={
                "days": [
                    {
                        "day": 1,
                        "itinerary": {
                            "path": [
                                {
                                    "stop_id": "early",
                                    "poi": {"name": "Early Walk"},
                                    "duration": 30,
                                    "scheduled_start": "07:25",
                                    "scheduled_end": "07:55",
                                    "is_locked": True,
                                },
                                {
                                    "stop_id": "gallery",
                                    "poi": {"name": "Fictional Gallery"},
                                    "duration": 60,
                                    "scheduled_start": "09:00",
                                    "scheduled_end": "10:00",
                                    "is_locked": True,
                                },
                            ]
                        },
                    }
                ]
            },
            revision=0,
        )
    )
    await db_session.commit()

    async with with_user_context(user=None, session=db_session):
        set_res = await set_stop_time(
            trip_id=trip_id,
            stop_id="gallery",
            scheduled_start="07:30",
        )

    assert set_res.ok is True
    assert "07:30-08:30" in set_res.summary
    assert "Conflict:" in set_res.summary
    assert "pinned at 07:30" in set_res.summary
    assert "reaches 08:10" in set_res.summary

    trip = await db_session.get(TripModel, trip_id)
    await db_session.refresh(trip)
    path = trip.itinerary_data["days"][0]["itinerary"]["path"]
    assert path[0]["scheduled_start"] == "07:25"
    assert path[1]["scheduled_start"] == "07:30"
    assert path[1]["scheduled_end"] == "08:30"
