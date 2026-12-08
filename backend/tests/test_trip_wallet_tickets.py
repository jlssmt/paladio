import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest
from httpx import AsyncClient
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.wallet_encryption import decrypt_wallet_secret
from app.db.models import (
    TripParticipantModel,
    TripTicketAttachmentModel,
    TripTicketModel,
    UserModel,
)
from app.schemas.ticket import TripTicketScanUpdate
from app.services import wallet_storage
from app.services.travel_document_scanner import classify_text_document, parse_iata_bcbp
from app.services.wallet_storage import save_temp_upload


def test_rules_scan_fills_boarding_details_only_for_an_unambiguous_leg():
    text = (
        "Boarding pass\nFlight: LH 123\nLAX FRA\n2026-07-11\n"
        "Gate: A15\nTerminal: T2\nBoarding time: 23:00"
    )
    draft = classify_text_document(text, 2026)
    assert draft.scan_update_eligible
    assert {
        key: draft.metadata.get(key) for key in ("gate", "terminal", "boarding_time")
    } == {
        "gate": "A15",
        "terminal": "T2",
        "boarding_time": "23:00",
    }

    combined = classify_text_document(f"{text}\nFlight: LH 456\nGate: Z99", 2026)
    assert not combined.scan_update_eligible


def test_hotel_text_scan_does_not_assume_eur_for_an_unlabelled_price():
    text = (
        "Hotel: Synthetic Stay\nBooking confirmation\nGuest: Alice Jones\nPrice: 125.00"
    )
    draft = classify_text_document(text, 2026)
    assert draft.ticket_type == "hotel"
    assert draft.price == 125
    assert draft.currency is None

    explicit = classify_text_document(text.replace("125.00", "USD 125.00"), 2026)
    assert explicit.price == 125
    assert explicit.currency == "USD"


def test_scanner_marks_only_rules_synthesized_times():
    hotel_date_only = classify_text_document(
        "Hotel: Synthetic Stay\nBooking confirmation\nGuest: Alice Jones\n"
        "Check-in: 2026-07-12\nCheck-out: 2026-07-14",
        2026,
    )
    assert hotel_date_only.start_time == "2026-07-12T15:00:00"
    assert hotel_date_only.end_time == "2026-07-14T11:00:00"
    assert hotel_date_only.field_confidence["start_time"] == 0
    assert hotel_date_only.field_confidence["end_time"] == 0

    hotel_times = classify_text_document(
        "Hotel: Synthetic Stay\nBooking confirmation\nGuest: Alice Jones\n"
        "Check-in: 2026-07-12 14:00\nCheck-out: 2026-07-14 10:00",
        2026,
    )
    assert hotel_times.start_time == "2026-07-12T14:00:00"
    assert hotel_times.end_time == "2026-07-14T10:00:00"
    assert hotel_times.field_confidence.get("start_time", 1) > 0
    assert hotel_times.field_confidence.get("end_time", 1) > 0

    hotel_midnight = classify_text_document(
        "Hotel: Synthetic Stay\nBooking confirmation\nGuest: Alice Jones\n"
        "Check-in: 2026-07-12 00:00\nCheck-out: 2026-07-14 10:00",
        2026,
    )
    assert hotel_midnight.start_time == "2026-07-12T00:00:00"
    assert hotel_midnight.field_confidence.get("start_time", 1) > 0

    flight_date_only = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n11 July 2026\nGate: A15",
        2026,
    )
    assert flight_date_only.start_time == "2026-07-11T10:00:00"
    assert flight_date_only.field_confidence["start_time"] == 0

    flight_midnight = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n11 July 2026\n"
        "Departure: 00:00\nGate: A15",
        2026,
    )
    assert flight_midnight.start_time == "2026-07-11T00:00:00"
    assert flight_midnight.field_confidence.get("start_time", 1) > 0

    flight_hyphen_date = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n2026-07-11\nGate: A15",
        2026,
    )
    # Preserve the existing scanner time while flagging the date fragment as synthetic.
    assert flight_hyphen_date.start_time == "2026-07-11T07:11:00"
    assert flight_hyphen_date.field_confidence["start_time"] == 0

    flight_amount = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n2026-07-11\nTotal: 19.50\nGate: A15",
        2026,
    )
    assert flight_amount.start_time == "2026-07-11T07:11:00"
    assert flight_amount.field_confidence["start_time"] == 0

    flight_arrival = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n2026-07-11\nArrival: 18:00\nGate: A15",
        2026,
    )
    assert flight_arrival.start_time == "2026-07-11T07:11:00"
    assert flight_arrival.field_confidence["start_time"] == 0

    flight_departure = classify_text_document(
        "Boarding pass\nFlight: LH 123\nLAX FRA\n2026-07-11\n"
        "Departure: 19:50\nGate: A15",
        2026,
    )
    assert flight_departure.start_time == "2026-07-11T19:50:00"
    assert flight_departure.field_confidence.get("start_time", 1) > 0

    attraction = classify_text_document(
        "Museum of Synthetic Art\nTicket\n2026-07-12\nAdmission",
        2026,
    )
    assert attraction.start_time == "2026-07-12T10:00:00"
    assert attraction.field_confidence["start_time"] == 0

    transit = classify_text_document(
        "Train ticket\nRenfe\n2026-07-12\nMadrid to Barcelona",
        2026,
    )
    assert transit.start_time == "2026-07-12T08:00:00"
    assert transit.field_confidence["start_time"] == 0


def test_scan_update_price_requires_a_valid_amount_currency_pair():
    base = {"upload_id": "scan", "expected_updated_at": "timestamp"}
    update = TripTicketScanUpdate.model_validate(
        {
            **base,
            "price": 0,
            "currency": " usd ",
        }
    )
    assert update.price == 0
    assert update.currency == "USD"

    for pair in (
        {"price": 0},
        {"price": -1, "currency": "EUR"},
        {"price": float("inf"), "currency": "EUR"},
        {"price": float("nan"), "currency": "EUR"},
        {"price": 1.001, "currency": "EUR"},
        {"price": 10_000_000_000, "currency": "EUR"},
        {"price": 1, "currency": "US$"},
    ):
        with pytest.raises(ValidationError):
            TripTicketScanUpdate.model_validate({**base, **pair})


def test_scan_update_accepts_explicit_hotel_wifi_metadata():
    update = TripTicketScanUpdate.model_validate(
        {
            "upload_id": "scan",
            "expected_updated_at": "timestamp",
            "metadata": {
                "wifi_ssid": "Synthetic Guest Network",
                "wifi_password": "TEST_ONLY_WIFI_VALUE",
            },
        }
    )
    assert update.metadata == {
        "wifi_ssid": "Synthetic Guest Network",
        "wifi_password": "TEST_ONLY_WIFI_VALUE",
    }


def test_scan_update_rejects_unsafe_fields_and_incomplete_time_groups():
    base = {"upload_id": "scan", "expected_updated_at": "timestamp"}
    for unsafe in (
        {"status": "cancelled"},
        {"expense_id": "expense-1"},
        {"visibility": "private"},
        {"holder_user_id": "user-1"},
        {"title": "Replacement title"},
        {"provider": "Replacement provider"},
        {"notes": "Replacement notes"},
        {"metadata": {"wifi_name": "synthetic"}},
    ):
        with pytest.raises(ValidationError):
            TripTicketScanUpdate.model_validate({**base, **unsafe})

    for incomplete in (
        {"start_tz": "UTC"},
        {"end_tz": "UTC"},
        {
            "start_time": "2026-07-12T10:00:00",
            "end_time": "2026-07-12T09:00:00",
        },
    ):
        with pytest.raises(ValidationError):
            TripTicketScanUpdate.model_validate({**base, **incomplete})

    assert (
        TripTicketScanUpdate.model_validate(
            {
                **base,
                "start_time": "2026-07-12T10:00:00Z",
                "start_tz": "UTC",
                "end_time": "2026-07-12T11:00:00Z",
                "end_tz": "UTC",
            }
        ).start_tz
        == "UTC"
    )
    naive = TripTicketScanUpdate.model_validate(
        {**base, "start_time": "2026-07-12T15:00:00"}
    )
    assert naive.start_time == datetime(2026, 7, 12, 15, tzinfo=timezone.utc)


@pytest.mark.asyncio
async def test_apply_ticket_scan_is_atomic_retryable_and_checks_access(
    async_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    uid = uuid.uuid4().hex[:8]
    headers = []
    for name in ("owner", "guest"):
        registered = await async_client.post(
            "/api/auth/register",
            json={
                "email": f"{name}_{uid}@paladio.com",
                "username": f"{name}_{uid}",
                "password": "Password123!",
            },
        )
        assert registered.status_code == 201
        headers.append({"Authorization": f"Bearer {registered.json()['access_token']}"})
    owner_headers, guest_headers = headers
    trip = await async_client.post(
        "/api/trips/",
        json={
            "destination": "Paris",
            "start_date": "2026-07-11",
            "end_date": "2026-07-13",
            "itinerary_data": {},
        },
        headers=owner_headers,
    )
    assert trip.status_code == 201, trip.text
    trip_id = trip.json()["id"]
    guest = await db_session.scalar(
        select(UserModel).where(UserModel.username == f"guest_{uid}")
    )
    participant = TripParticipantModel(
        id=str(uuid.uuid4()),
        trip_id=trip_id,
        user_id=guest.id,
        name="Guest",
        role="viewer",
    )
    db_session.add(participant)
    await db_session.commit()

    tickets_url = f"/api/trips/{trip_id}/tickets"
    created = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Original booking",
            "start_time": "2026-07-11T23:30:00-07:00",
            "reference_code": "ORIG",
            "price": 200,
            "visibility": "private",
            "metadata": {"flight_number": "LH123", "terminal": "T1"},
        },
        headers=owner_headers,
    )
    assert created.status_code == 201
    before = created.json()
    ticket_url = f"{tickets_url}/{before['id']}"
    existing = await async_client.post(
        f"{ticket_url}/attachments",
        files={"file": ("booking.txt", b"Original booking", "text/plain")},
        headers=owner_headers,
    )
    assert existing.status_code == 201

    original = b"New boarding pass"
    upload_id = await save_temp_upload(
        original, "pass.txt", "text/plain", trip_id, before["created_by"]
    )
    update_url = f"{ticket_url}/scan-update"
    update = {
        "upload_id": upload_id,
        "expected_updated_at": before["updated_at"],
        "seat_or_room": "9A",
        "barcode_value": "secret-barcode",
        "barcode_format": "aztec",
        "metadata": {"gate": "A15", "boarding_time": "23:00"},
    }

    assert (
        await async_client.post(update_url, json=update, headers=guest_headers)
    ).status_code == 403
    participant.role = "traveler"
    await db_session.commit()
    assert (
        await async_client.post(update_url, json=update, headers=guest_headers)
    ).status_code == 404
    await async_client.put(
        ticket_url, json={"visibility": "trip"}, headers=owner_headers
    )
    assert (
        await async_client.post(update_url, json=update, headers=guest_headers)
    ).status_code == 404
    latest = (await async_client.get(ticket_url, headers=owner_headers)).json()
    assert (
        await async_client.post(update_url, json=update, headers=owner_headers)
    ).status_code == 409
    update["expected_updated_at"] = latest["updated_at"]
    assert (await async_client.get(ticket_url, headers=owner_headers)).json() == latest

    def fail_write(_path, _content):
        raise OSError("Storage unavailable")

    with monkeypatch.context() as storage_failure:
        storage_failure.setattr(Path, "write_bytes", fail_write)
        with pytest.raises(OSError, match="Storage unavailable"):
            await async_client.post(update_url, json=update, headers=owner_headers)
    await db_session.rollback()
    assert (await async_client.get(ticket_url, headers=owner_headers)).json() == latest

    saved = await async_client.post(update_url, json=update, headers=owner_headers)
    assert saved.status_code == 200
    after = saved.json()
    retry = await async_client.post(update_url, json=update, headers=owner_headers)
    assert retry.status_code == 200
    assert retry.json() == after
    assert after["seat_or_room"] == "9A"
    assert after["barcode_value"] == "secret-barcode"
    assert after["metadata"] == {**before["metadata"], **update["metadata"]}
    for key in ("price", "reference_code", "start_time", "title"):
        assert after[key] == before[key]
    assert len(after["attachments"]) == 2
    assert existing.json() in after["attachments"]
    repeated_upload = await save_temp_upload(
        original, "renamed.txt", "text/plain", trip_id, before["created_by"]
    )
    duplicate = await async_client.post(
        update_url,
        json={
            **update,
            "upload_id": repeated_upload,
            "expected_updated_at": after["updated_at"],
        },
        headers=owner_headers,
    )
    assert duplicate.status_code == 409
    assert duplicate.json() == {"detail": "wallet_duplicate_document"}
    assert (await async_client.get(ticket_url, headers=owner_headers)).json() == after
    new_attachment = next(
        item for item in after["attachments"] if item["filename"] == "pass.txt"
    )
    downloaded = await async_client.get(
        f"{ticket_url}/attachments/{new_attachment['id']}", headers=owner_headers
    )
    assert downloaded.content == original

    attachment_only_ticket = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Synthetic itinerary flight",
            "source": "itinerary",
            "metadata": {"flight_number": "ZZ987"},
        },
        headers=owner_headers,
    )
    assert attachment_only_ticket.status_code == 201
    before_attach_only = attachment_only_ticket.json()
    assert before_attach_only["user_modified"] is False
    attach_only_bytes = b"%PDF attachment-only regression"
    attach_only_upload = await save_temp_upload(
        attach_only_bytes,
        "synthetic.pdf",
        "application/pdf",
        trip_id,
        before["created_by"],
    )
    attach_only_body = {
        "upload_id": attach_only_upload,
        "expected_updated_at": before_attach_only["updated_at"],
    }
    attach_only_url = f"{tickets_url}/{before_attach_only['id']}/scan-update"
    attach_only = await async_client.post(
        attach_only_url, json=attach_only_body, headers=owner_headers
    )
    assert attach_only.status_code == 200
    after_attach_only = attach_only.json()
    assert after_attach_only["title"] == before_attach_only["title"]
    assert after_attach_only["metadata"] == before_attach_only["metadata"]
    assert after_attach_only["user_modified"] is False
    assert len(after_attach_only["attachments"]) == 1
    attach_only_retry = await async_client.post(
        attach_only_url, json=attach_only_body, headers=owner_headers
    )
    assert attach_only_retry.status_code == 200
    assert attach_only_retry.json() == after_attach_only

    hotel = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "hotel",
            "title": "Synthetic hotel booking",
            "provider": "Example Hotel",
            "reference_code": "HOTEL-PRICE",
            "price": None,
        },
        headers=owner_headers,
    )
    assert hotel.status_code == 201
    hotel_before = hotel.json()
    hotel_url = f"{tickets_url}/{hotel_before['id']}/scan-update"
    hotel_upload = await save_temp_upload(
        b"synthetic hotel receipt",
        "hotel.pdf",
        "application/pdf",
        trip_id,
        hotel_before["created_by"],
    )
    missing_currency = await async_client.post(
        hotel_url,
        json={
            "upload_id": hotel_upload,
            "expected_updated_at": hotel_before["updated_at"],
            "price": 0,
        },
        headers=owner_headers,
    )
    assert missing_currency.status_code == 422
    assert (
        await async_client.get(
            f"{tickets_url}/{hotel_before['id']}", headers=owner_headers
        )
    ).json() == hotel_before

    hotel_update = {
        "upload_id": hotel_upload,
        "expected_updated_at": hotel_before["updated_at"],
        "price": 0,
        "currency": "USD",
    }
    saved_hotel = await async_client.post(
        hotel_url, json=hotel_update, headers=owner_headers
    )
    assert saved_hotel.status_code == 200
    hotel_after = saved_hotel.json()
    assert hotel_after["price"] == 0
    assert hotel_after["currency"] == "USD"
    assert (
        await async_client.post(hotel_url, json=hotel_update, headers=owner_headers)
    ).json() == hotel_after

    wifi_update = {
        "upload_id": hotel_upload,
        "expected_updated_at": hotel_after["updated_at"],
        "metadata": {
            "wifi_ssid": "Synthetic Guest Network",
            "wifi_password": "TEST_ONLY_WIFI_VALUE",
        },
    }
    saved_wifi = await async_client.post(
        hotel_url, json=wifi_update, headers=owner_headers
    )
    assert saved_wifi.status_code == 200
    hotel_with_wifi = saved_wifi.json()
    assert hotel_with_wifi["metadata"]["wifi_ssid"] == "Synthetic Guest Network"
    assert hotel_with_wifi["metadata"]["wifi_password"] == "TEST_ONLY_WIFI_VALUE"
    assert (
        await async_client.post(hotel_url, json=wifi_update, headers=owner_headers)
    ).json() == hotel_with_wifi

    conflict_wifi = {
        **wifi_update,
        "expected_updated_at": hotel_with_wifi["updated_at"],
        "metadata": {
            **wifi_update["metadata"],
            "wifi_password": "OTHER_TEST_ONLY_VALUE",
        },
    }
    wifi_conflict = await async_client.post(
        hotel_url, json=conflict_wifi, headers=owner_headers
    )
    assert wifi_conflict.status_code == 409
    assert (
        await async_client.get(
            f"{tickets_url}/{hotel_before['id']}", headers=owner_headers
        )
    ).json() == hotel_with_wifi

    replacement_upload = await save_temp_upload(
        b"replacement hotel receipt",
        "replacement.pdf",
        "application/pdf",
        trip_id,
        hotel_before["created_by"],
    )
    replacement = await async_client.post(
        hotel_url,
        json={
            "upload_id": replacement_upload,
            "expected_updated_at": hotel_with_wifi["updated_at"],
            "price": 80,
            "currency": "EUR",
        },
        headers=owner_headers,
    )
    assert replacement.status_code == 200
    replaced = replacement.json()
    assert replaced["price"] == 80
    assert replaced["currency"] == "EUR"
    assert replaced["metadata"]["wifi_ssid"] == "Synthetic Guest Network"
    assert replaced["metadata"]["wifi_password"] == "TEST_ONLY_WIFI_VALUE"
    stale_replacement = await async_client.post(
        hotel_url,
        json={
            "upload_id": replacement_upload,
            "expected_updated_at": hotel_with_wifi["updated_at"],
            "price": 90,
            "currency": "EUR",
        },
        headers=owner_headers,
    )
    assert stale_replacement.status_code == 409
    assert (
        await async_client.get(
            f"{tickets_url}/{hotel_before['id']}", headers=owner_headers
        )
    ).json() == replaced


def test_rules_scan_extracts_explicit_hotel_wifi_without_booking_header():
    standalone = classify_text_document("WLAN-Passwort: TEST_ONLY_WIFI_VALUE")
    assert standalone.ticket_type == "hotel"
    assert standalone.metadata["wifi_password"] == "TEST_ONLY_WIFI_VALUE"
    assert "TEST_ONLY_WIFI_VALUE" not in standalone.title

    labeled_network = classify_text_document(
        "Hotel network: Synthetic Guest Network\nWi-Fi password: TEST_ONLY_WIFI_VALUE"
    )
    assert labeled_network.ticket_type == "hotel"
    assert labeled_network.metadata["wifi_ssid"] == "Synthetic Guest Network"
    assert labeled_network.metadata["wifi_password"] == "TEST_ONLY_WIFI_VALUE"

    unrelated = classify_text_document(
        "Website account password: TEST_ONLY_ACCOUNT_VALUE"
    )
    assert unrelated.ticket_type != "hotel"
    assert "wifi_password" not in unrelated.metadata

    phrased = classify_text_document(
        "Password for the Wi-Fi: TEST_ONLY_PHRASED_VALUE\n"
        "Hotel WLAN Netzwerk: Synthetic Guest WLAN"
    )
    assert phrased.ticket_type == "hotel"
    assert phrased.metadata["wifi_password"] == "TEST_ONLY_PHRASED_VALUE"
    assert phrased.metadata["wifi_ssid"] == "Synthetic Guest WLAN"


def test_wifi_label_regexes_resist_polynomial_redos():
    import time

    from app.services.travel_document_scanner import (
        WIFI_PASSWORD_LABEL,
        WIFI_SSID_LABEL,
    )

    adversarial_inputs = [
        "\t" * 20000 + "x",
        "\n\t" * 5000 + "x",
        "password for" + "\t" * 20000 + "x",
        "password for the" + "\t" * 20000 + "x",
        "wifi" + "\t" * 20000 + "x",
    ]
    start = time.perf_counter()
    for sample in adversarial_inputs:
        assert WIFI_SSID_LABEL.search(sample) is None
        assert WIFI_PASSWORD_LABEL.search(sample) is None
    assert time.perf_counter() - start < 0.5


@pytest.mark.asyncio
async def test_scan_update_applies_selected_overwrites_and_protects_linked_prices(
    async_client: AsyncClient,
):
    uid = uuid.uuid4().hex[:8]
    registered = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"fields_{uid}@paladio.com",
            "username": f"fields_{uid}",
            "password": "Password123!",
        },
    )
    assert registered.status_code == 201
    headers = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    trip = await async_client.post(
        "/api/trips/",
        json={
            "destination": "Synthetic City",
            "start_date": "2026-07-11",
            "end_date": "2026-07-13",
            "itinerary_data": {},
        },
        headers=headers,
    )
    assert trip.status_code == 201, trip.text
    trip_id = trip.json()["id"]
    tickets_url = f"/api/trips/{trip_id}/tickets"
    created = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Synthetic overwrite flight",
            "start_time": "2026-07-12T06:30:00Z",
            "start_tz": "America/Los_Angeles",
            "end_time": "2026-07-12T09:00:00Z",
            "end_tz": "America/Los_Angeles",
            "seat_or_room": "1A",
            "access_code": "synthetic-old-access-code",
            "barcode_value": "synthetic-old-barcode",
            "barcode_format": "qr",
            "price": 200,
            "currency": "EUR",
            "metadata": {
                "flight_number": "LH123",
                "origin_iata": "LAX",
                "destination_iata": "FRA",
                "terminal": "T1",
            },
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    before = created.json()
    ticket_url = f"{tickets_url}/{before['id']}"
    upload_id = await save_temp_upload(
        b"Synthetic overwrite boarding pass",
        "overwrite.txt",
        "text/plain",
        trip_id,
        before["created_by"],
    )
    update_url = f"{ticket_url}/scan-update"
    update = {
        "upload_id": upload_id,
        "expected_updated_at": before["updated_at"],
        "start_time": "2026-07-12T06:45:00Z",
        "start_tz": "America/Los_Angeles",
        "seat_or_room": "9C",
        "access_code": "synthetic-new-access-code",
        "barcode_value": "synthetic-new-barcode",
        "barcode_format": "aztec",
        "metadata": {"gate": "A15", "terminal": "T2"},
    }
    saved = await async_client.post(update_url, json=update, headers=headers)
    assert saved.status_code == 200, saved.text
    after = saved.json()
    assert after["seat_or_room"] == "9C"
    assert after["access_code"] == "synthetic-new-access-code"
    assert after["barcode_value"] == "synthetic-new-barcode"
    assert after["barcode_format"] == "aztec"
    assert after["start_time"].startswith("2026-07-12T06:45:00")
    assert after["start_tz"] == "America/Los_Angeles"
    assert after["metadata"]["gate"] == "A15"
    assert after["metadata"]["terminal"] == "T2"
    assert after["price"] == 200
    assert after["expense_id"] is None
    retry = await async_client.post(update_url, json=update, headers=headers)
    assert retry.status_code == 200
    assert retry.json() == after

    naive_ticket = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "hotel",
            "title": "Synthetic date-only stay",
        },
        headers=headers,
    )
    assert naive_ticket.status_code == 201, naive_ticket.text
    naive_before = naive_ticket.json()
    naive_upload = await save_temp_upload(
        b"Synthetic date-only confirmation",
        "date-only.txt",
        "text/plain",
        trip_id,
        naive_before["created_by"],
    )
    naive_url = f"{tickets_url}/{naive_before['id']}/scan-update"
    naive_body = {
        "upload_id": naive_upload,
        "expected_updated_at": naive_before["updated_at"],
        "start_time": "2026-07-12T15:00:00",
    }
    naive_saved = await async_client.post(naive_url, json=naive_body, headers=headers)
    assert naive_saved.status_code == 200, naive_saved.text
    naive_after = naive_saved.json()
    assert naive_after["start_time"] == "2026-07-12T15:00:00+00:00"
    assert naive_after["start_tz"] is None
    naive_retry = await async_client.post(naive_url, json=naive_body, headers=headers)
    assert naive_retry.status_code == 200
    assert naive_retry.json() == naive_after

    trip_view = (
        await async_client.get(f"/api/trips/{trip_id}", headers=headers)
    ).json()
    participant_id = trip_view["participants"][0]["id"]
    assigned = await async_client.post(
        f"/api/trips/{trip_id}/expenses",
        json={
            "wallet_ticket_id": before["id"],
            "payer_id": participant_id,
            "description": "Synthetic overwrite flight",
            "amount": 200,
            "currency": "EUR",
            "category": "transport",
            "splits": [{"participant_id": participant_id, "amount": 200}],
        },
        headers=headers,
    )
    assert assigned.status_code == 201, assigned.text
    linked = (await async_client.get(ticket_url, headers=headers)).json()
    assert linked["expense_id"] == assigned.json()["id"]
    price_upload = await save_temp_upload(
        b"Synthetic replacement receipt",
        "receipt.txt",
        "text/plain",
        trip_id,
        linked["created_by"],
    )
    blocked = await async_client.post(
        update_url,
        json={
            "upload_id": price_upload,
            "expected_updated_at": linked["updated_at"],
            "price": 250,
            "currency": "EUR",
        },
        headers=headers,
    )
    assert blocked.status_code == 409
    assert blocked.json() == {
        "detail": "Ticket price is linked to an expense. Edit that expense instead."
    }
    unchanged = (await async_client.get(ticket_url, headers=headers)).json()
    assert unchanged["price"] == 200
    assert unchanged["expense_id"] == assigned.json()["id"]
    expenses = await async_client.get(f"/api/trips/{trip_id}/expenses", headers=headers)
    assert expenses.json()[0]["amount"] == 200


@pytest.mark.asyncio
async def test_wallet_tickets_crud_and_auth(
    async_client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
):
    uid = uuid.uuid4().hex[:8]

    # Register User A (Alice)
    res_a = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"alice_{uid}@paladio.com",
            "username": f"alice_{uid}",
            "password": "Password123!",
        },
    )
    assert res_a.status_code == 201
    token_a = res_a.json()["access_token"]
    headers_a = {"Authorization": f"Bearer {token_a}"}

    # Register User B (Bob)
    res_b = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"bob_{uid}@paladio.com",
            "username": f"bob_{uid}",
            "password": "Password123!",
        },
    )
    assert res_b.status_code == 201
    token_b = res_b.json()["access_token"]
    headers_b = {"Authorization": f"Bearer {token_b}"}

    # Alice creates Trip 1
    create_trip_res = await async_client.post(
        "/api/trips/",
        json={
            "destination": "Sevilla",
            "start_date": "2026-10-18T10:00:00",
            "end_date": "2026-10-23T15:00:00",
            "itinerary_data": {
                "outbound_flight": {
                    "origin_iata": "MAD",
                    "destination_iata": "SVQ",
                    "departure_time": "2026-10-18T10:00:00",
                    "arrival_time": "2026-10-18T11:05:00",
                    "flight_number": "IB3166",
                    "airline": "Iberia",
                },
                "inbound_flight": {
                    "origin_iata": "SVQ",
                    "destination_iata": "MAD",
                    "departure_time": "2026-10-23T14:00:00",
                    "arrival_time": "2026-10-23T15:05:00",
                    "flight_number": "IB3167",
                    "airline": "Iberia",
                },
                "travel_constraints": {
                    "hotel": {
                        "name": "Hotel Alfonso XIII",
                        "address": "Calle San Fernando 2, Sevilla",
                    }
                },
                "days": [
                    {
                        "day": 1,
                        "itinerary": {
                            "path": [
                                {
                                    "poi": {
                                        "id": "catedral_sevilla",
                                        "name": "Catedral de Sevilla",
                                        "category": "monument",
                                        "cost_eur": 12.0,
                                    },
                                    "scheduled_start": "16:00",
                                }
                            ]
                        },
                    }
                ],
            },
        },
        headers=headers_a,
    )
    assert create_trip_res.status_code == 201
    trip_id = create_trip_res.json()["id"]

    # 1. Verify auto-seeding on creation:
    # Expect 2 flight tickets + 1 hotel ticket = 3 seeded tickets
    tickets_res = await async_client.get(
        f"/api/trips/{trip_id}/tickets", headers=headers_a
    )
    assert tickets_res.status_code == 200
    tickets = tickets_res.json()
    assert len(tickets) == 3

    # Check TripResponse contains tickets_count
    trip_get_res = await async_client.get(f"/api/trips/{trip_id}", headers=headers_a)
    assert trip_get_res.status_code == 200
    assert trip_get_res.json()["tickets_count"] == 3

    # 2. Check Idempotent Sync:
    sync_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets/sync", headers=headers_a
    )
    assert sync_res.status_code == 200
    sync_data = sync_res.json()
    assert sync_data["created_count"] == 0
    assert len(sync_data["tickets"]) == 3

    # 3. Check Suggestions for Attraction:
    sugg_res = await async_client.get(
        f"/api/trips/{trip_id}/tickets/suggestions", headers=headers_a
    )
    assert sugg_res.status_code == 200
    suggestions = sugg_res.json()
    assert len(suggestions) == 1
    assert suggestions[0]["name"] == "Catedral de Sevilla"

    # 4. Manual Ticket Creation:
    create_manual_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets",
        json={
            "ticket_type": "hotel",
            "title": "Apartamento Santa Cruz Access",
            "provider": "Airbnb",
            "price": 10,
            "access_code": "8492-PIN",
            "barcode_value": "QR-SECRET-9941",
            "barcode_format": "qr",
            "seat_or_room": "Door #3B",
            "status": "confirmed",
            "visibility": "private",  # Only Alice can see this!
        },
        headers=headers_a,
    )
    assert create_manual_res.status_code == 201
    manual_ticket = create_manual_res.json()
    ticket_id = manual_ticket["id"]
    assert manual_ticket["access_code"] == "8492-PIN"
    assert manual_ticket["barcode_value"] == "QR-SECRET-9941"

    # Verify Encryption at Rest:
    db_ticket = (
        await db_session.execute(
            select(TripTicketModel).where(TripTicketModel.id == ticket_id)
        )
    ).scalar_one()
    assert db_ticket.access_code != "8492-PIN"
    assert db_ticket.barcode_value != "QR-SECRET-9941"
    assert decrypt_wallet_secret(db_ticket.access_code) == "8492-PIN"

    # 5. Authorization and IDOR check:
    # Bob is NOT a participant yet, so Bob cannot access Alice's trip or private ticket
    bob_get_res = await async_client.get(
        f"/api/trips/{trip_id}/tickets/{ticket_id}", headers=headers_b
    )
    assert bob_get_res.status_code in (403, 404)

    # Existing-ticket upload needs both write access and access to the ticket.
    pdf = (
        Path(__file__).parent
        / "fixtures/travel_documents/boarding_passes/flixbus_de_synthetic.pdf"
    )
    original = pdf.read_bytes()
    attachments_url = f"/api/trips/{trip_id}/tickets/{ticket_id}/attachments"
    upload = {"file": (pdf.name, original, "application/octet-stream")}
    bob = (
        await db_session.execute(
            select(UserModel).where(UserModel.username == f"bob_{uid}")
        )
    ).scalar_one()
    add_guest = await async_client.post(
        f"/api/trips/{trip_id}/participants",
        json={"name": "Bob", "user_id": bob.id, "role": "viewer"},
        headers=headers_a,
    )
    assert add_guest.status_code == 201
    guest_id = add_guest.json()["id"]
    participant = await db_session.get(TripParticipantModel, guest_id)
    assert (
        await async_client.post(attachments_url, files=upload, headers=headers_b)
    ).status_code == 403
    participant.role = "traveler"
    await db_session.commit()
    assert (
        await async_client.post(attachments_url, files=upload, headers=headers_b)
    ).status_code == 404
    assert (
        await async_client.post(
            attachments_url,
            files={"file": ("fake.pdf", b"\x80\x81 not a PDF", "application/pdf")},
            headers=headers_a,
        )
    ).status_code == 415
    assert (
        await async_client.post(
            attachments_url,
            files={
                "file": (
                    "too-big.pdf",
                    b"%PDF" + b"0" * (10 * 1024 * 1024),
                    "application/pdf",
                )
            },
            headers=headers_a,
        )
    ).status_code == 413
    attached = await async_client.post(attachments_url, files=upload, headers=headers_a)
    assert attached.status_code == 201
    assert attached.json()["mime_type"] == "application/pdf"
    downloaded = await async_client.get(
        f"{attachments_url}/{attached.json()['id']}", headers=headers_a
    )
    assert downloaded.status_code == 200
    assert downloaded.content == original

    tickets_url = f"/api/trips/{trip_id}/tickets"
    renamed_upload = {"file": ("renamed.pdf", original, "application/pdf")}
    scanner = AsyncMock(return_value=([], ""))
    settings = AsyncMock(return_value={"wallet_import_mode": "llm"})
    with monkeypatch.context() as scan_mocks:
        scan_mocks.setattr("app.api.tickets.scan_travel_document", scanner)
        scan_mocks.setattr(
            "app.api.tickets.SettingsService.get_domain_settings", settings
        )
        for url, data in (
            (f"{tickets_url}/scan", {}),
            (f"{tickets_url}/scan", {"ticket_id": ticket_id}),
            (attachments_url, {}),
        ):
            duplicate = await async_client.post(
                url, files=renamed_upload, data=data, headers=headers_a
            )
            assert duplicate.status_code == 409
            assert duplicate.json() == {"detail": "wallet_duplicate_document"}
        hidden_target = await async_client.post(
            f"{tickets_url}/scan",
            files=renamed_upload,
            data={"ticket_id": ticket_id},
            headers=headers_b,
        )
        assert hidden_target.status_code == 404
        scanner.assert_not_called()
        settings.assert_not_called()
        current = await async_client.get(
            f"{tickets_url}/{ticket_id}", headers=headers_a
        )
        assert current.json()["attachments"] == [attached.json()]
        assert len((await async_client.get(tickets_url, headers=headers_a)).json()) == 4

        # Bob cannot see Alice's private attachment, and staging remains retryable.
        for _ in range(2):
            retry_scan = await async_client.post(
                f"{tickets_url}/scan", files=renamed_upload, headers=headers_b
            )
            assert retry_scan.status_code == 200
        changed = original[:-1] + bytes([original[-1] ^ 1])
        different_scan = await async_client.post(
            f"{tickets_url}/scan",
            files={"file": (pdf.name, changed, "application/pdf")},
            headers=headers_a,
        )
        assert different_scan.status_code == 200
        staged_only = b"%PDF scanned but never attached"
        for _ in range(2):
            abandoned_scan = await async_client.post(
                f"{tickets_url}/scan",
                files={"file": ("abandoned.pdf", staged_only, "application/pdf")},
                headers=headers_a,
            )
            assert abandoned_scan.status_code == 200
        assert [call.args[0] for call in scanner.await_args_list] == [
            original,
            original,
            changed,
            staged_only,
            staged_only,
        ]
        assert settings.await_count == 5

    # A collaborator may create tickets, but cannot claim the owner's staged scan.
    # The same bytes saved on a different ticket do not block an explicit card scan.
    target_id = tickets[0]["id"]
    scan = await async_client.post(
        f"{tickets_url}/scan",
        files=upload,
        data={"ticket_id": target_id},
        headers=headers_a,
    )
    assert scan.status_code == 200
    payload = {
        **scan.json()["drafts"][0],
        "upload_id": scan.json()["upload_id"],
        "source": "scan",
    }
    assert (
        await async_client.post(tickets_url, json=payload, headers=headers_b)
    ).status_code == 404
    confirmed = await async_client.post(tickets_url, json=payload, headers=headers_a)
    assert confirmed.status_code == 201
    saved = confirmed.json()
    assert saved["metadata"]["destination_station"] == "Hamburg (ZOB)"
    assert saved["barcode_value"] == "FLIXBUS-TEST-3047261589"
    assert len(saved["attachments"]) == 1
    original_url = (
        f"{tickets_url}/{saved['id']}/attachments/{saved['attachments'][0]['id']}"
    )
    assert (await async_client.get(original_url, headers=headers_a)).content == original

    # One scan can back several tickets: the second ticket gets its own identical copy.
    second = await async_client.post(tickets_url, json=payload, headers=headers_a)
    assert second.status_code == 201
    second_saved = second.json()
    assert len(second_saved["attachments"]) == 1
    assert second_saved["attachments"][0]["id"] != saved["attachments"][0]["id"]
    assert second_saved["attachments"][0]["sha256"] == saved["attachments"][0]["sha256"]
    other_card = await async_client.post(
        f"{tickets_url}/{target_id}/attachments",
        files=renamed_upload,
        headers=headers_a,
    )
    assert other_card.status_code == 201
    assert other_card.json()["sha256"] == attached.json()["sha256"]
    visible_duplicate = await async_client.post(
        f"{tickets_url}/scan", files=renamed_upload, headers=headers_b
    )
    assert visible_duplicate.status_code == 409

    # 6. Ticket Update:
    update_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets",
        json={
            "ticket_type": "transit",
            "title": "Renfe AVE Sevilla -> Madrid",
            "provider": "Renfe",
            "status": "confirmed",
            "seat_or_room": "Coche 5, Plaza 12A",
        },
        headers=headers_a,
    )
    assert update_res.status_code == 201
    transit_id = update_res.json()["id"]

    edit_res = await async_client.put(
        f"/api/trips/{trip_id}/tickets/{transit_id}",
        json={"seat_or_room": "Coche 5, Plaza 14B"},
        headers=headers_a,
    )
    assert edit_res.status_code == 200
    assert edit_res.json()["seat_or_room"] == "Coche 5, Plaza 14B"
    assert edit_res.json()["user_modified"] is True

    # 7. Delete Ticket:
    del_res = await async_client.delete(
        f"/api/trips/{trip_id}/tickets/{transit_id}", headers=headers_a
    )
    assert del_res.status_code == 200

    # Verify 404 after deletion
    check_del = await async_client.get(
        f"/api/trips/{trip_id}/tickets/{transit_id}", headers=headers_a
    )
    assert check_del.status_code == 404

    # Ticket prices become ledger expenses only after explicitly assigning a payer/split.
    public_ticket_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets",
        json={
            "ticket_type": "transit",
            "title": "Seville bus pass",
            "price": 20,
            "currency": "EUR",
        },
        headers=headers_a,
    )
    assert public_ticket_res.status_code == 201
    public_ticket = public_ticket_res.json()
    trip_participant = trip_get_res.json()["participants"][0]["id"]

    # Even a trip editor cannot convert another user's private ticket to an expense.
    private_assignment = await async_client.post(
        f"/api/trips/{trip_id}/expenses",
        json={
            "wallet_ticket_id": ticket_id,
            "payer_id": trip_participant,
            "description": "Private hotel",
            "amount": 10,
            "splits": [{"participant_id": trip_participant, "amount": 10}],
        },
        headers=headers_b,
    )
    assert private_assignment.status_code == 404
    assign_url = f"/api/trips/{trip_id}/expenses"
    assign_payload = {
        "wallet_ticket_id": public_ticket["id"],
        "payer_id": trip_participant,
        "description": public_ticket["title"],
        "amount": public_ticket["price"],
        "currency": public_ticket["currency"],
        "category": "transport",
        "split_type": "equal",
        "splits": [
            {"participant_id": trip_participant, "amount": 10},
            {"participant_id": guest_id, "amount": 10},
        ],
    }
    assigned = await async_client.post(
        assign_url, json=assign_payload, headers=headers_a
    )
    assert assigned.status_code == 201, assigned.text
    expense_id = assigned.json()["id"]
    assigned_splits = assigned.json()["splits"]
    assert assigned.json()["amount"] == 20
    assert len(assigned_splits) == 2
    linked_ticket = await async_client.get(
        f"/api/trips/{trip_id}/tickets/{public_ticket['id']}", headers=headers_a
    )
    assert linked_ticket.json()["expense_id"] == expense_id

    # A retry returns the linked expense unchanged instead of creating or mutating one.
    retry = await async_client.post(
        assign_url,
        json={
            **assign_payload,
            "payer_id": guest_id,
            "description": "Do not replace",
            "amount": 1,
            "splits": [{"participant_id": guest_id, "amount": 1}],
        },
        headers=headers_a,
    )
    assert retry.status_code == 201
    assert retry.json()["id"] == expense_id
    assert retry.json()["payer_id"] == trip_participant
    assert retry.json()["amount"] == 20
    assert retry.json()["description"] == public_ticket["title"]
    assert retry.json()["splits"] == assigned_splits
    expenses_after_assignment = await async_client.get(assign_url, headers=headers_a)
    assert [expense["id"] for expense in expenses_after_assignment.json()] == [
        expense_id
    ]


@pytest.mark.asyncio
async def test_delete_ticket_attachment_is_scoped_retryable_and_preserves_checksums(
    async_client: AsyncClient,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
):
    uid = uuid.uuid4().hex[:8]
    owner_res = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"attachment_owner_{uid}@paladio.com",
            "username": f"attachment_owner_{uid}",
            "password": "Password123!",
        },
    )
    collaborator_res = await async_client.post(
        "/api/auth/register",
        json={
            "email": f"attachment_collab_{uid}@paladio.com",
            "username": f"attachment_collab_{uid}",
            "password": "Password123!",
        },
    )
    assert owner_res.status_code == collaborator_res.status_code == 201
    owner_headers = {"Authorization": f"Bearer {owner_res.json()['access_token']}"}
    collaborator_headers = {
        "Authorization": f"Bearer {collaborator_res.json()['access_token']}"
    }

    trip_ids = []
    for destination in ("Sevilla", "Lisbon"):
        response = await async_client.post(
            "/api/trips/",
            json={
                "destination": destination,
                "start_date": "2026-10-18T10:00:00",
                "end_date": "2026-10-23T15:00:00",
                "itinerary_data": {"days": []},
            },
            headers=owner_headers,
        )
        assert response.status_code == 201
        trip_ids.append(response.json()["id"])
    trip_id, other_trip_id = trip_ids
    tickets_url = f"/api/trips/{trip_id}/tickets"

    async def create_ticket(title: str, visibility: str = "trip") -> dict:
        response = await async_client.post(
            tickets_url,
            json={
                "ticket_type": "other",
                "title": title,
                "status": "confirmed",
                "price": 20,
                "currency": "EUR",
                "visibility": visibility,
            },
            headers=owner_headers,
        )
        assert response.status_code == 201
        return response.json()

    first_ticket = await create_ticket("Synthetic first copy")
    second_ticket = await create_ticket("Synthetic private copy", "private")
    content = (
        b"Hotel: Synthetic Delete Regression\nBooking confirmation\nPrice: 10.00 EUR"
    )

    async def attach(ticket_id: str) -> dict:
        response = await async_client.post(
            f"{tickets_url}/{ticket_id}/attachments",
            files={"file": ("synthetic-delete.txt", content, "text/plain")},
            headers=owner_headers,
        )
        assert response.status_code == 201
        return response.json()

    first_attachment = await attach(first_ticket["id"])
    second_attachment = await attach(second_ticket["id"])
    assert first_attachment["sha256"] == second_attachment["sha256"]
    keep_bytes = (
        b"Hotel: Synthetic Keep Regression\nBooking confirmation\nPrice: 5.00 EUR"
    )
    kept_attachment_res = await async_client.post(
        f"{tickets_url}/{first_ticket['id']}/attachments",
        files={"file": ("synthetic-keep.txt", keep_bytes, "text/plain")},
        headers=owner_headers,
    )
    assert kept_attachment_res.status_code == 201
    kept_attachment = kept_attachment_res.json()

    # A #61 expense link survives attachment deletion because the ticket stays intact.
    trip_res = await async_client.get(f"/api/trips/{trip_id}", headers=owner_headers)
    payer_id = trip_res.json()["participants"][0]["id"]
    expense_res = await async_client.post(
        f"/api/trips/{trip_id}/expenses",
        json={
            "wallet_ticket_id": first_ticket["id"],
            "payer_id": payer_id,
            "description": "Synthetic linked wallet cost",
            "amount": 20,
            "currency": "EUR",
            "category": "transport",
            "split_type": "equal",
            "splits": [{"participant_id": payer_id, "amount": 20}],
        },
        headers=owner_headers,
    )
    assert expense_res.status_code == 201, expense_res.text
    expense_id = expense_res.json()["id"]
    linked = await async_client.get(
        f"{tickets_url}/{first_ticket['id']}", headers=owner_headers
    )
    assert linked.json()["expense_id"] == expense_id

    collaborator = (
        await db_session.execute(
            select(UserModel).where(UserModel.username == f"attachment_collab_{uid}")
        )
    ).scalar_one()
    participant = TripParticipantModel(
        id=str(uuid.uuid4()),
        trip_id=trip_id,
        user_id=collaborator.id,
        name="Collaborator",
        role="viewer",
    )
    db_session.add(participant)
    await db_session.commit()

    first_url = (
        f"{tickets_url}/{first_ticket['id']}/attachments/{first_attachment['id']}"
    )
    private_url = (
        f"{tickets_url}/{second_ticket['id']}/attachments/{second_attachment['id']}"
    )
    assert (
        await async_client.delete(first_url, headers=collaborator_headers)
    ).status_code == 403
    participant.role = "traveler"
    await db_session.commit()
    assert (
        await async_client.delete(private_url, headers=collaborator_headers)
    ).status_code == 404
    assert (
        await async_client.delete(
            f"/api/trips/{other_trip_id}/tickets/{first_ticket['id']}"
            f"/attachments/{first_attachment['id']}",
            headers=owner_headers,
        )
    ).status_code == 404

    owner = (
        await db_session.execute(
            select(UserModel).where(UserModel.username == f"attachment_owner_{uid}")
        )
    ).scalar_one()
    first_row = (
        await db_session.execute(
            select(TripTicketAttachmentModel).where(
                TripTicketAttachmentModel.id == first_attachment["id"]
            )
        )
    ).scalar_one()
    first_file = Path(first_row.storage_path)
    second_row = (
        await db_session.execute(
            select(TripTicketAttachmentModel).where(
                TripTicketAttachmentModel.id == second_attachment["id"]
            )
        )
    ).scalar_one()
    second_file = Path(second_row.storage_path)
    assert first_file.read_bytes() == second_file.read_bytes() == content

    # Confinement check: a tampered row cannot make one ticket delete another's bytes.
    original_path = first_row.storage_path
    first_row.storage_path = str(second_file)
    wallet_storage.delete_ticket_attachment_file(first_ticket["id"], first_row)
    assert first_file.is_file() and second_file.is_file()
    first_row.storage_path = original_path

    from app.wallet.service import delete_attachment

    with monkeypatch.context() as patch:
        patch.setattr(
            db_session,
            "commit",
            AsyncMock(side_effect=RuntimeError("database commit failed")),
        )
        with pytest.raises(RuntimeError, match="database commit failed"):
            await delete_attachment(
                trip_id,
                first_ticket["id"],
                first_attachment["id"],
                owner,
                db_session,
            )
    assert first_file.is_file()
    assert (
        await db_session.execute(
            select(TripTicketAttachmentModel).where(
                TripTicketAttachmentModel.id == first_attachment["id"]
            )
        )
    ).scalar_one()

    deleted = await async_client.delete(first_url, headers=owner_headers)
    assert deleted.status_code == 200
    assert not first_file.exists()
    assert (
        await db_session.execute(
            select(TripTicketAttachmentModel).where(
                TripTicketAttachmentModel.id == first_attachment["id"]
            )
        )
    ).scalar_one_or_none() is None
    kept = await async_client.get(
        f"{tickets_url}/{first_ticket['id']}", headers=owner_headers
    )
    assert kept.status_code == 200
    assert kept.json()["title"] == first_ticket["title"]
    assert kept.json()["price"] == 20
    assert kept.json()["expense_id"] == expense_id
    assert [item["id"] for item in kept.json()["attachments"]] == [
        kept_attachment["id"]
    ]
    kept_download = await async_client.get(
        f"{tickets_url}/{first_ticket['id']}/attachments/{kept_attachment['id']}",
        headers=owner_headers,
    )
    assert kept_download.content == keep_bytes
    expenses = await async_client.get(
        f"/api/trips/{trip_id}/expenses", headers=owner_headers
    )
    assert [expense["id"] for expense in expenses.json()] == [expense_id]
    other_copy = await async_client.get(private_url, headers=owner_headers)
    assert other_copy.status_code == 200
    assert other_copy.content == content
    assert second_file.is_file()

    # The remaining copy still blocks a general drop but not a ticket-targeted re-import.
    general_scan = await async_client.post(
        f"{tickets_url}/scan",
        data={"raw_text": content.decode()},
        headers=owner_headers,
    )
    assert general_scan.status_code == 409
    targeted_scan = await async_client.post(
        f"{tickets_url}/scan",
        data={"raw_text": content.decode(), "ticket_id": first_ticket["id"]},
        headers=owner_headers,
    )
    assert targeted_scan.status_code == 200
    reattached = await attach(first_ticket["id"])
    assert reattached["id"] != first_attachment["id"]
    assert reattached["sha256"] == first_attachment["sha256"]
    assert (
        await async_client.get(
            f"{tickets_url}/{first_ticket['id']}/attachments/{reattached['id']}",
            headers=owner_headers,
        )
    ).content == content

    for url in (
        f"{tickets_url}/{first_ticket['id']}/attachments/{reattached['id']}",
        private_url,
    ):
        assert (
            await async_client.delete(url, headers=owner_headers)
        ).status_code == 200
    unique_scan = await async_client.post(
        f"{tickets_url}/scan",
        data={"raw_text": content.decode()},
        headers=owner_headers,
    )
    assert unique_scan.status_code == 200


@pytest.mark.asyncio
async def test_bcbp_and_scan_pipeline(async_client: AsyncClient):
    # Test deterministic IATA BCBP parser
    # Standard IATA BCBP string format:
    # M1DESMARAIS/LUC       EABC123 YULCDGAF 0346 291Y014A0024 100
    sample_bcbp = "M1GARCIA/CARLOS       EIB1234 MADSVQIB 3166 291Y012A0001 100"
    parsed = parse_iata_bcbp(sample_bcbp, trip_start_year=2026)
    assert parsed is not None
    assert parsed["holder_name"] == "GARCIA CARLOS"
    assert parsed["reference_code"] == "IB1234"
    assert parsed["origin_iata"] == "MAD"
    assert parsed["destination_iata"] == "SVQ"
    assert "3166" in parsed["flight_number"]
    assert parsed["seat"] == "012A"

    # Create dummy trip
    create_trip_res = await async_client.post(
        "/api/trips/",
        json={
            "destination": "Madrid",
            "start_date": "2026-10-18T10:00:00",
            "end_date": "2026-10-23T15:00:00",
            "itinerary_data": {"days": []},
        },
    )
    assert create_trip_res.status_code == 201
    trip_id = create_trip_res.json()["id"]

    # Test scan endpoint with raw text containing hotel door code
    hotel_text = """
    Booking Confirmation: The Grand Luxury Hotel
    Check-in: 2026-10-18
    Room: Suite 402
    Door Code / Keypad PIN: 4921
    Address: Calle Sierpes 15, Sevilla
    Reservation Ref: HTL99421
    """
    scan_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets/scan",
        data={"raw_text": hotel_text},
    )
    assert scan_res.status_code == 200
    scan_data = scan_res.json()
    assert len(scan_data["drafts"]) > 0
    draft = scan_data["drafts"][0]
    assert draft["ticket_type"] == "hotel"
    assert draft["access_code"] == "4921"
    assert draft["reference_code"] == "HTL99421"
    assert scan_data["upload_id"] is not None

    # Confirm the draft by creating a ticket with upload_id
    confirm_res = await async_client.post(
        f"/api/trips/{trip_id}/tickets",
        json={
            "ticket_type": draft["ticket_type"],
            "title": draft["title"],
            "access_code": draft["access_code"],
            "reference_code": draft["reference_code"],
            "upload_id": scan_data["upload_id"],
        },
    )
    assert confirm_res.status_code == 201
    confirmed = confirm_res.json()
    assert len(confirmed["attachments"]) == 1
    assert confirmed["attachments"][0]["filename"] == "pasted_text.txt"


@pytest.mark.asyncio
async def test_one_scan_attaches_to_every_ticket_it_creates(async_client: AsyncClient):
    trip_ids = []
    for destination in ("Madrid", "Lisbon"):
        res = await async_client.post(
            "/api/trips/",
            json={
                "destination": destination,
                "start_date": "2026-10-18T10:00:00",
                "end_date": "2026-10-23T15:00:00",
                "itinerary_data": {"days": []},
            },
        )
        assert res.status_code == 201
        trip_ids.append(res.json()["id"])
    trip_id, other_trip_id = trip_ids

    raw_text = "Booking Confirmation: The Grand Luxury Hotel\nReservation Ref: HTL99421\nCheck-in: 2026-10-18"
    scan = await async_client.post(
        f"/api/trips/{trip_id}/tickets/scan", data={"raw_text": raw_text}
    )
    assert scan.status_code == 200
    payload = {
        **scan.json()["drafts"][0],
        "upload_id": scan.json()["upload_id"],
        "source": "scan",
    }

    tickets_url = f"/api/trips/{trip_id}/tickets"
    first = (await async_client.post(tickets_url, json=payload)).json()
    second_res = await async_client.post(tickets_url, json=payload)
    assert second_res.status_code == 201
    second = second_res.json()
    assert first["id"] != second["id"]
    assert len(first["attachments"]) == 1
    assert len(second["attachments"]) == 1
    assert first["attachments"][0]["sha256"] == second["attachments"][0]["sha256"]
    for ticket in (first, second):
        attachment = ticket["attachments"][0]
        downloaded = await async_client.get(
            f"{tickets_url}/{ticket['id']}/attachments/{attachment['id']}"
        )
        assert downloaded.status_code == 200
        assert downloaded.content == raw_text.encode("utf-8")

    # The staged scan stays bound to the trip it was uploaded for.
    other = await async_client.post(f"/api/trips/{other_trip_id}/tickets", json=payload)
    assert other.status_code == 404
    other_scan = await async_client.post(
        f"/api/trips/{other_trip_id}/tickets/scan", data={"raw_text": raw_text}
    )
    assert other_scan.status_code == 200
    assert other_scan.json()["drafts"]


@pytest.mark.asyncio
async def test_create_ticket_promotes_multiple_staged_uploads_atomically(
    async_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    trip_ids = []
    for destination in ("Madrid", "Lisbon"):
        response = await async_client.post(
            "/api/trips/",
            json={
                "destination": destination,
                "start_date": "2026-10-18T10:00:00",
                "end_date": "2026-10-23T15:00:00",
                "itinerary_data": {"days": []},
            },
        )
        assert response.status_code == 201
        trip_ids.append(response.json()["id"])
    owner_trip, other_trip = trip_ids

    owned_uploads = [
        await save_temp_upload(
            f"synthetic ticket source {index}".encode(),
            f"source-{index}.pdf",
            "application/pdf",
            other_trip,
            None,
        )
        for index in range(2)
    ]
    tickets_url = f"/api/trips/{other_trip}/tickets"
    created = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Synthetic flight",
            "status": "confirmed",
            "upload_ids": owned_uploads,
            "source": "scan",
        },
    )
    assert created.status_code == 201, created.text
    ticket = created.json()
    assert len(ticket["attachments"]) == 2
    assert {attachment["filename"] for attachment in ticket["attachments"]} == {
        "source-0.pdf",
        "source-1.pdf",
    }

    foreign_upload = await save_temp_upload(
        b"foreign staged source", "foreign.pdf", "application/pdf", owner_trip, None
    )
    another_owned_upload = await save_temp_upload(
        b"another staged source", "owned.pdf", "application/pdf", other_trip, None
    )
    foreign_create = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Must not be created",
            "upload_ids": [foreign_upload, another_owned_upload],
            "source": "scan",
        },
    )
    assert foreign_create.status_code == 404
    assert len((await async_client.get(tickets_url)).json()) == 1

    failed_uploads = [
        await save_temp_upload(
            f"synthetic retry source {index}".encode(),
            f"retry-{index}.pdf",
            "application/pdf",
            other_trip,
            None,
        )
        for index in range(2)
    ]
    original_save = wallet_storage.save_ticket_attachment
    written_paths: list[Path] = []
    calls = 0

    async def fail_second_attachment(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise OSError("Storage interrupted")
        attachment = await original_save(*args, **kwargs)
        written_paths.append(Path(attachment.storage_path))
        return attachment

    with monkeypatch.context() as patch:
        patch.setattr(wallet_storage, "save_ticket_attachment", fail_second_attachment)
        with pytest.raises(OSError, match="Storage interrupted"):
            await async_client.post(
                tickets_url,
                json={
                    "ticket_type": "flight",
                    "title": "Must roll back",
                    "upload_ids": failed_uploads,
                    "source": "scan",
                },
            )

    assert calls == 2
    assert written_paths and all(not path.exists() for path in written_paths)
    assert len((await async_client.get(tickets_url)).json()) == 1

    retry = await async_client.post(
        tickets_url,
        json={
            "ticket_type": "flight",
            "title": "Retry after rollback",
            "upload_ids": failed_uploads,
            "source": "scan",
        },
    )
    assert retry.status_code == 201, retry.text
    assert len(retry.json()["attachments"]) == 2
    assert len((await async_client.get(tickets_url)).json()) == 2


@pytest.mark.asyncio
async def test_trip_creation_seeds_scanned_documents(async_client: AsyncClient):
    scanned_doc = {
        "ticket_type": "flight",
        "title": "FR112 DUB → MAD",
        "provider": "Ryanair",
        "reference_code": "OSGTSE",
        "holder_name": "Lynsey-Anne Duncan-Williams",
        "seat_or_room": "28A",
        "departure_date": "2015-09-18 13:05:00",
        "metadata": {
            "origin_iata": "DUB",
            "destination_iata": "MAD",
            "flight_number": "FR112",
            "carrier": "Ryanair",
            "seat": "28A",
        },
        "status": "confirmed",
    }

    create_res = await async_client.post(
        "/api/trips/",
        json={
            "destination": "Madrid",
            "start_date": "2015-09-18T13:05:00",
            "end_date": "2015-09-23T18:00:00",
            "itinerary_data": {
                "destination": "Madrid",
                "days": [],
                "scanned_documents": [scanned_doc],
            },
        },
    )
    assert create_res.status_code == 201
    trip_id = create_res.json()["id"]

    # Retrieve wallet tickets for this trip
    tickets_res = await async_client.get(f"/api/trips/{trip_id}/tickets")
    assert tickets_res.status_code == 200
    tickets = tickets_res.json()
    assert len(tickets) >= 1

    flight_ticket = next((t for t in tickets if t["reference_code"] == "OSGTSE"), None)
    assert flight_ticket is not None
    assert flight_ticket["ticket_type"] == "flight"
    assert flight_ticket["provider"] == "Ryanair"
    assert flight_ticket["holder_name"] == "Lynsey-Anne Duncan-Williams"
    assert flight_ticket["seat_or_room"] == "28A"
    assert flight_ticket["status"] == "confirmed"


@pytest.mark.asyncio
async def test_sync_overnight_bare_time_flight_reconciles_seeded_tickets(
    db_session: AsyncSession,
):
    from app.db.models import TripModel
    from app.wallet.seeding import sync_trip_tickets

    trip_id = f"overnight-{uuid.uuid4().hex[:8]}"
    trip = TripModel(
        id=trip_id,
        destination="Tokyo",
        start_date="2026-12-08",
        end_date="2026-12-12",
        itinerary_data={
            "days": [
                {
                    "day": 1,
                    "date": "2026-12-08",
                    "flight_info": {
                        "origin_iata": "MAD",
                        "destination_iata": "HND",
                        "departure_time": "10:15",
                        "arrival_time": "08:30",
                        "airline": "ANA",
                        "flight_number": "NH 206",
                        "pnr": "TYO88K",
                    },
                }
            ]
        },
    )
    db_session.add(trip)
    db_session.add(
        TripTicketModel(
            id=f"{trip_id}-tkt-1",
            trip_id=trip_id,
            ticket_type="flight",
            title="ANA NH 206 (MAD → HND)",
            provider="ANA",
            reference_code="TYO88K",
            source="itinerary",
            source_ref=f"{trip_id}-tkt-1",
            ticket_metadata={
                "origin_iata": "MAD",
                "destination_iata": "HND",
                "flight_number": "NH 206",
            },
        )
    )
    db_session.add(
        TripTicketModel(
            id=f"{trip_id}-tkt-4",
            trip_id=trip_id,
            ticket_type="attraction",
            title="Sensō-ji — Timed Entry",
            provider="Sensō-ji",
            reference_code="ENT-TOK-104",
            source="itinerary",
            source_ref=f"{trip_id}-tkt-4",
        )
    )
    await db_session.commit()

    res = await sync_trip_tickets(trip, db_session)
    assert res["created_count"] == 0
    assert res["updated_count"] == 1

    rows = (
        (
            await db_session.execute(
                select(TripTicketModel).where(TripTicketModel.trip_id == trip_id)
            )
        )
        .scalars()
        .all()
    )
    assert len(rows) == 2
    flt = next(r for r in rows if r.ticket_type == "flight")
    assert flt.start_time is not None and flt.end_time is not None
    assert flt.end_time >= flt.start_time


@pytest.mark.asyncio
async def test_wallet_storage_blocks_dot_wipe_and_meta_collision(tmp_path, monkeypatch):
    from app.services import wallet_storage

    base = tmp_path / "wallet_base"
    temp = base / "temp"
    base.mkdir()
    temp.mkdir()
    monkeypatch.setattr(wallet_storage, "STORAGE_BASE_DIR", base)
    monkeypatch.setattr(wallet_storage, "TEMP_STORAGE_DIR", temp)

    for bad_part in ("", ".", "..", "../other", "sub/dir"):
        with pytest.raises(ValueError):
            wallet_storage._safe_join(base, bad_part)

    with pytest.raises(ValueError):
        wallet_storage._safe_join(base)

    # Filename colliding with metadata + newline injection in mime_type
    upload_id = await wallet_storage.save_temp_upload(
        content=b"PDF_BYTES",
        filename="meta.json",
        mime_type="application/pdf\nforged_filename.txt",
        trip_id="trip-a",
        uploader_id="owner-a",
    )
    assert await wallet_storage.get_temp_upload(upload_id, "trip-b", "owner-a") is None
    assert await wallet_storage.get_temp_upload(upload_id, "trip-a", "owner-b") is None
    loaded = await wallet_storage.get_temp_upload(upload_id, "trip-a", "owner-a")
    assert loaded is not None
    content, safe_name, clean_mime = loaded
    assert content == b"PDF_BYTES"
    assert safe_name == "upload.bin"
    assert "\n" not in clean_mime
    assert "\r" not in clean_mime

    session = Mock(spec=AsyncSession)
    session.commit = AsyncMock(side_effect=RuntimeError("commit interrupted"))
    with pytest.raises(RuntimeError, match="commit interrupted"):
        await wallet_storage.promote_temp_upload(
            upload_id, "trip-a", "owner-a", "ticket", session
        )
    assert (
        await wallet_storage.get_temp_upload(upload_id, "trip-a", "owner-a") == loaded
    )
    assert not any((base / "ticket").iterdir())


@pytest.mark.asyncio
async def test_stale_temp_uploads_are_purged_on_next_save(tmp_path, monkeypatch):
    from app.services import wallet_storage

    base = tmp_path / "wallet_base"
    temp = base / "temp"
    outside = tmp_path / "outside"
    temp.mkdir(parents=True)
    outside.mkdir()
    monkeypatch.setattr(wallet_storage, "STORAGE_BASE_DIR", base)
    monkeypatch.setattr(wallet_storage, "TEMP_STORAGE_DIR", temp)

    stale = temp / "stale-upload"
    fresh = temp / "fresh-upload"
    link = temp / "link-upload"
    stale.mkdir()
    fresh.mkdir()
    link.symlink_to(outside, target_is_directory=True)
    expired = time.time() - wallet_storage.TEMP_UPLOAD_MAX_AGE_SECONDS - 60
    os.utime(stale, (expired, expired))
    os.utime(link, (expired, expired), follow_symlinks=False)

    upload_id = await wallet_storage.save_temp_upload(
        b"PDF_BYTES", "ticket.pdf", "application/pdf", "trip-a", "owner-a"
    )

    assert not stale.exists()
    assert fresh.exists()
    assert outside.exists()
    assert (temp / upload_id).is_dir()
    # A different trip cannot claim the staged upload.
    session = Mock(spec=AsyncSession)
    assert (
        await wallet_storage.promote_temp_upload(
            upload_id, "trip-b", "owner-a", "ticket", session
        )
        is None
    )
    session.add.assert_not_called()
