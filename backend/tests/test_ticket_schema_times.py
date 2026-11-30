from datetime import datetime

import pytest

from app.schemas.ticket import TripTicketCreate, TripTicketUpdate


def test_create_accepts_offset_start_with_date_only_end():
    ticket = TripTicketCreate(
        title="Hotel",
        ticket_type="hotel",
        start_time="2026-12-04T15:00:00+07:00",
        end_time="2026-12-21",
    )

    assert ticket.start_time == datetime.fromisoformat("2026-12-04T15:00:00+07:00")
    assert ticket.end_time == datetime(2026, 12, 21)


def test_update_accepts_offset_start_with_date_only_end():
    update = TripTicketUpdate(
        start_time="2026-12-04T15:00:00+07:00", end_time="2026-12-21"
    )

    assert update.end_time == datetime(2026, 12, 21)


@pytest.mark.parametrize(
    "model", [TripTicketCreate, TripTicketUpdate], ids=["create", "update"]
)
def test_mixed_offset_pair_still_rejects_real_end_before_start(model):
    kwargs = {"start_time": "2026-12-04T15:00:00+07:00", "end_time": "2026-12-04T05:00"}
    if model is TripTicketCreate:
        kwargs.update(title="Hotel", ticket_type="hotel")

    with pytest.raises(ValueError, match="end_time must be greater than or equal"):
        model(**kwargs)
