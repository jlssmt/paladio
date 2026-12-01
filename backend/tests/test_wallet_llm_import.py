import json
from email.message import EmailMessage
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from app.api import tickets
from app.services import travel_document_scanner as scanner
from app.services.llm_service import LLMService
from fastapi import HTTPException, UploadFile
from pydantic_ai.messages import ModelResponse, ToolCallPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel


@pytest.mark.parametrize("llm_enabled", [False, True])
async def test_labeled_standalone_wifi_text_uses_rules_in_both_modes(monkeypatch, llm_enabled):
    get_model = AsyncMock()
    monkeypatch.setattr(LLMService, "get_model_async", get_model)
    text = (
        "Hotel network: Synthetic Guest Network\n"
        "WLAN-Passwort: TEST_ONLY_WIFI_VALUE"
    )

    drafts, excerpt = await scanner.scan_travel_document(
        text.encode(),
        "wallet.txt",
        llm_session=AsyncMock() if llm_enabled else None,
    )

    assert excerpt == text
    assert len(drafts) == 1
    assert drafts[0].ticket_type == "hotel"
    assert drafts[0].metadata["wifi_ssid"] == "Synthetic Guest Network"
    assert drafts[0].metadata["wifi_password"] == "TEST_ONLY_WIFI_VALUE"
    assert "TEST_ONLY_WIFI_VALUE" not in drafts[0].title
    get_model.assert_not_awaited()


@pytest.mark.parametrize("source", ["pdf", "screenshot", "text", "email", "rules"])
async def test_wallet_scan_returns_booking_drafts(monkeypatch, source):
    routes = [("FRA", "MAD"), ("MAD", "LIS"), ("LIS", "MAD"), ("MAD", "FRA")]
    text = "\n".join(
        f"Flug LH{i}: Abflug {origin}, Ankunft {destination}"
        for i, (origin, destination) in enumerate(routes, start=1)
    )

    def extract(messages, info):
        prompt = next(
            part for part in messages[-1].parts if isinstance(part, UserPromptPart)
        )
        assert prompt.content == (
            f"Flugbuchung\n\n{text}\n" if source == "email" else text
        )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    info.output_tools[0].name,
                    {
                        "drafts": [
                            {
                                "ticket_type": "flight",
                                "title": f"{origin} → {destination}",
                                "metadata": {
                                    "origin_iata": origin,
                                    "destination_iata": destination,
                                },
                            }
                            for origin, destination in routes
                        ]
                    },
                )
            ]
        )

    get_model = AsyncMock(return_value=FunctionModel(extract))
    monkeypatch.setattr(LLMService, "get_model_async", get_model)
    monkeypatch.setattr(
        tickets,
        "check_trip_access",
        AsyncMock(return_value=(SimpleNamespace(start_date=None), None)),
    )
    monkeypatch.setattr(tickets, "save_temp_upload", AsyncMock(return_value="staged"))
    monkeypatch.setattr(tickets, "reject_duplicate_document", AsyncMock())
    monkeypatch.setattr(tickets, "list_tickets", AsyncMock(return_value=[]))
    suggest_matches = AsyncMock(return_value=[])
    monkeypatch.setattr(tickets, "suggest_wallet_ticket_matches", suggest_matches)
    record = (
        None
        if source == "rules"
        else SimpleNamespace(value={"wallet_import_mode": "llm"})
    )
    session = AsyncMock()
    session.execute.return_value = Mock(**{"scalar_one_or_none.return_value": record})

    file = None
    if source == "pdf":
        monkeypatch.setattr(
            scanner, "extract_text_from_pdf", lambda *args, **kwargs: (text, [])
        )
        file = UploadFile(BytesIO(b"%PDF"), filename="flights.pdf")
    elif source == "screenshot":
        monkeypatch.setattr(scanner, "run_tesseract_ocr", lambda _: text)
        file = UploadFile(BytesIO(b"\x89PNG\r\n\x1a\n"), filename="flights.png")
    elif source == "email":
        email = EmailMessage()
        email["Subject"] = "Flugbuchung"
        email.set_content(text)
        email.add_attachment(
            b"private attachment", maintype="application", subtype="pdf"
        )
        file = UploadFile(BytesIO(email.as_bytes()), filename="flights.eml")

    response = await tickets.scan_ticket(
        "trip",
        file=file,
        raw_text=None if file else text,
        ticket_id=None,
        current_user=None,
        session=session,
    )

    assert response.upload_id == "staged"
    session.commit.assert_not_awaited()
    if source == "rules":
        get_model.assert_not_awaited()
        suggest_matches.assert_not_awaited()
        assert len(response.drafts) == 1
    else:
        get_model.assert_awaited_once_with(session=session)
        suggest_matches.assert_awaited_once()
        assert [
            (draft.metadata.get("origin_iata"), draft.metadata.get("destination_iata"))
            for draft in response.drafts
        ] == routes


async def test_llm_pdf_import_reads_vector_barcode_from_rendered_page(monkeypatch):
    import numpy as np
    import zxingcpp
    from PIL import Image

    page = BytesIO()
    qr = zxingcpp.create_barcode("PNR-42", zxingcpp.BarcodeFormat.QRCode)
    Image.fromarray(np.array(zxingcpp.write_barcode_to_image(qr))).save(page, "PNG")
    monkeypatch.setattr(
        scanner,
        "extract_text_from_pdf",
        lambda *args, **kwargs: ("Buchung FRA-MAD", []),
    )
    monkeypatch.setattr(scanner, "render_pdf_to_images", lambda _: [page.getvalue()])

    def extract(messages, info):
        draft = {"ticket_type": "flight", "title": "FRA → MAD"}
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"drafts": [draft]})]
        )

    monkeypatch.setattr(
        LLMService, "get_model_async", AsyncMock(return_value=FunctionModel(extract))
    )

    drafts, _ = await scanner.scan_travel_document(
        b"%PDF", "ticket.pdf", llm_session=AsyncMock()
    )

    assert [(d.barcode_value, d.barcode_format) for d in drafts] == [("PNR-42", "qr")]


async def test_llm_wallet_import_localizes_naive_times_from_airport_zones(monkeypatch):
    def extract(messages, info):
        draft = {
            "ticket_type": "flight",
            "title": "FRA → MCT",
            "start_time": "2026-12-03T18:40:00",
            "end_time": "2026-12-04T05:55:00",
            "metadata": {"origin_iata": "FRA", "destination_iata": "MCT"},
        }
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"drafts": [draft]})]
        )

    monkeypatch.setattr(
        LLMService, "get_model_async", AsyncMock(return_value=FunctionModel(extract))
    )

    drafts = await scanner._extract_wallet_bookings("FRA-MCT", 2026, AsyncMock())

    (draft,) = drafts
    assert draft.start_tz == "Europe/Berlin"
    assert draft.end_tz == "Asia/Muscat"
    assert draft.start_time == "2026-12-03T18:40:00+01:00"
    assert draft.end_time == "2026-12-04T05:55:00+04:00"


async def test_llm_wallet_import_keeps_offsets_invalid_zones_and_dates(monkeypatch):
    def extract(messages, info):
        drafts = [
            {
                "ticket_type": "hotel",
                "title": "Hotel with offset",
                "start_time": "2026-12-03T18:40:00+01:00",
                "start_tz": "Europe/Berlin",
            },
            {
                "ticket_type": "other",
                "title": "Unknown zone",
                "start_time": "2026-12-03T18:40:00",
                "start_tz": "Mars/Olympus",
            },
            {
                "ticket_type": "hotel",
                "title": "Date only",
                "end_time": "2026-12-04",
                "end_tz": "Europe/Berlin",
            },
            {
                "ticket_type": "hotel",
                "title": "Unparseable",
                "start_time": "soon",
                "start_tz": "Europe/Berlin",
            },
        ]
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"drafts": drafts})]
        )

    monkeypatch.setattr(
        LLMService, "get_model_async", AsyncMock(return_value=FunctionModel(extract))
    )

    drafts = await scanner._extract_wallet_bookings("hotels", 2026, AsyncMock())

    assert [(d.start_time, d.start_tz, d.end_time, d.end_tz) for d in drafts] == [
        ("2026-12-03T18:40:00+01:00", "Europe/Berlin", None, None),
        ("2026-12-03T18:40:00", "Mars/Olympus", None, None),
        (None, None, "2026-12-04", "Europe/Berlin"),
        ("soon", "Europe/Berlin", None, None),
    ]


async def test_llm_wallet_import_sanitizes_price_and_currency(monkeypatch):
    def extract(messages, info):
        drafts = [
            {
                "ticket_type": "flight",
                "title": "FRA → MCT",
                "price": 380.5,
                "currency": "eur",
            },
            {"ticket_type": "hotel", "title": "Hotel", "price": 12, "currency": "€"},
            {"ticket_type": "hotel", "title": "Refund", "price": -5, "currency": "EUR"},
            {"ticket_type": "hotel", "title": "NaN", "price": float("nan")},
            {"ticket_type": "hotel", "title": "Missing", "price": 3600},
        ]
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"drafts": drafts})]
        )

    monkeypatch.setattr(
        LLMService, "get_model_async", AsyncMock(return_value=FunctionModel(extract))
    )

    drafts = await scanner._extract_wallet_bookings("prices", 2026, AsyncMock())

    assert [(d.price, d.currency) for d in drafts] == [
        (380.5, "EUR"),
        (12, None),
        (None, "EUR"),
        (None, None),
        (3600, None),
    ]
    assert drafts[0].warnings == [] and drafts[2].warnings == []
    assert drafts[1].warnings == ["Currency not recognised; check the price"]
    assert drafts[4].warnings == ["Currency not recognised; check the price"]


def test_wallet_output_schema_lists_every_metadata_field():
    schema = json.dumps(scanner.WalletBookingExtraction.model_json_schema())

    for model in (
        scanner.FlightMetadata,
        scanner.HotelMetadata,
        scanner.AttractionMetadata,
        scanner.TransitMetadata,
    ):
        for field in model.model_fields:
            assert f'"{field}"' in schema


async def test_llm_wallet_import_keeps_flight_metadata_keys(monkeypatch):
    metadata = {
        "terminal": "1",
        "gate": "A12",
        "boarding_time": "18:05",
        "origin_iata": "FRA",
        "destination_iata": "MCT",
    }

    def extract(messages, info):
        draft = {
            "ticket_type": "flight",
            "title": "FRA → MCT",
            "start_time": "2026-12-03T18:40:00",
            "metadata": metadata,
        }
        return ModelResponse(
            parts=[ToolCallPart(info.output_tools[0].name, {"drafts": [draft]})]
        )

    monkeypatch.setattr(
        LLMService, "get_model_async", AsyncMock(return_value=FunctionModel(extract))
    )

    (draft,) = await scanner._extract_wallet_bookings("FRA-MCT", 2026, AsyncMock())

    assert draft.metadata == metadata
    assert draft.start_tz == "Europe/Berlin"


def _wallet_match_ticket(
    ticket_id, title, *, holder="Alex Doe", metadata=None, **extra
):
    return SimpleNamespace(
        id=ticket_id,
        ticket_type=extra.pop("ticket_type", "flight"),
        title=title,
        provider=extra.pop("provider", "Lufthansa"),
        holder_name=holder,
        start_time=extra.pop("start_time", None),
        end_time=None,
        start_tz=extra.pop("start_tz", None),
        location_or_venue=extra.pop("location_or_venue", None),
        reference_code=extra.pop("reference_code", None),
        status=extra.pop("status", "confirmed"),
        holder_user_id=None,
        metadata=metadata or {},
        **extra,
    )


async def test_wallet_matcher_uses_bounded_shortlist_and_excludes_sensitive_fields(
    monkeypatch,
):
    draft = scanner.TravelDocumentDraft(
        ticket_type="flight",
        title="Lufthansa flight LH123 FRA Madrid",
        provider="Lufthansa",
        holder_name="Alex Doe",
        metadata={
            "flight_number": "LH123",
            "origin_iata": "FRA",
            "destination_iata": "MAD",
        },
    )
    tickets_in_trip = [
        _wallet_match_ticket(
            f"valid-{index}",
            "Lufthansa flight LH123 FRA Madrid",
            metadata={
                "flight_number": "LH123",
                "origin_iata": "FRA",
                "destination_iata": "MAD",
            },
            reference_code=f"SENSITIVE-PNR-{index}",
            notes="PRIVATE-NOTE",
            access_code="SECRET-ACCESS",
            barcode_value="SECRET-BARCODE",
            price=420,
        )
        for index in range(10)
    ]
    tickets_in_trip += [
        _wallet_match_ticket(
            "wrong-route",
            "Lufthansa flight LH123 FRA Madrid",
            metadata={
                "flight_number": "LH123",
                "origin_iata": "FRA",
                "destination_iata": "LIS",
            },
        ),
        _wallet_match_ticket(
            "wrong-traveler",
            "Lufthansa flight LH123 FRA Madrid",
            holder="Different Traveler",
            metadata={
                "flight_number": "LH123",
                "origin_iata": "FRA",
                "destination_iata": "MAD",
            },
        ),
    ]

    provider = AsyncMock(
        return_value=scanner.WalletTicketMatchSuggestions(
            matches=[{"draft_index": 0, "ticket_id": "wrong-route"}]
        )
    )
    monkeypatch.setattr(LLMService, "run_structured_extraction", provider)

    suggestions = await scanner.suggest_wallet_ticket_matches(
        [draft], tickets_in_trip, AsyncMock()
    )

    assert suggestions == []
    provider.assert_awaited_once()
    payload = json.loads(provider.call_args.kwargs["prompt"])
    candidates = payload["drafts"][0]["candidates"]
    assert len(candidates) == 8
    assert "wrong-route" not in {candidate["id"] for candidate in candidates}
    assert "wrong-traveler" not in {candidate["id"] for candidate in candidates}
    prompt = provider.call_args.kwargs["prompt"]
    for secret in (
        "SENSITIVE-PNR",
        "PRIVATE-NOTE",
        "SECRET-ACCESS",
        "SECRET-BARCODE",
        '"price"',
    ):
        assert secret not in prompt


async def test_wallet_matcher_uses_local_date_and_allows_missing_fields(monkeypatch):
    draft = scanner.TravelDocumentDraft(
        ticket_type="flight",
        title="Lufthansa flight FRA Madrid",
        provider="Lufthansa",
        holder_name="Alex Doe",
        start_time="2026-07-12T00:30:00+02:00",
        start_tz="Europe/Berlin",
        metadata={"origin_iata": "FRA", "destination_iata": "MAD"},
    )
    candidate = _wallet_match_ticket(
        "utc-ticket",
        "Lufthansa flight FRA Madrid",
        holder=None,
        start_time="2026-07-11T22:30:00+00:00",
        metadata={"origin_iata": "FRA", "passenger_count": 1},
    )
    multi_passenger_without_holder = _wallet_match_ticket(
        "multi-passenger-unknown",
        "Lufthansa flight FRA Madrid",
        holder=None,
        start_time="2026-07-11T22:30:00+00:00",
        start_tz="Europe/Berlin",
        metadata={
            "origin_iata": "FRA",
            "passenger_count": 2,
        },
    )
    no_evidence = _wallet_match_ticket(
        "unrelated-ticket",
        "Unrelated voucher",
        holder=None,
        provider="Other operator",
        metadata={},
    )
    provider = AsyncMock(
        return_value=scanner.WalletTicketMatchSuggestions(
            matches=[{"draft_index": 0, "ticket_id": "utc-ticket"}]
        )
    )
    monkeypatch.setattr(LLMService, "run_structured_extraction", provider)
    assert scanner._wallet_match_score(candidate, draft) == 11

    suggestions = await scanner.suggest_wallet_ticket_matches(
        [draft],
        [candidate, multi_passenger_without_holder, no_evidence],
        AsyncMock(),
    )

    assert suggestions == [{"draft_index": 0, "ticket_id": "utc-ticket"}]
    payload = json.loads(provider.call_args.kwargs["prompt"])
    (entry,) = payload["drafts"]
    assert entry["draft"]["date"] == "2026-07-12T00:30"
    assert entry["candidates"][0]["date"] == "2026-07-12T00:30"
    assert [item["id"] for item in entry["candidates"]] == ["utc-ticket"]
    provider.assert_awaited_once()


async def test_wallet_matcher_ignores_invalid_and_ambiguous_provider_ids(monkeypatch):
    drafts = [
        scanner.TravelDocumentDraft(
            ticket_type="hotel",
            title="Hotel Alpha Madrid",
            holder_name="Alex Doe",
            metadata={},
        ),
        scanner.TravelDocumentDraft(
            ticket_type="hotel",
            title="Hotel Beta Lisbon",
            holder_name="Pat Doe",
            metadata={},
        ),
    ]
    candidates = [
        _wallet_match_ticket(
            "hotel-alpha",
            "Hotel Alpha Madrid",
            holder="Alex Doe",
            ticket_type="hotel",
            provider="Hotel Group",
            location_or_venue="Madrid",
        ),
        _wallet_match_ticket(
            "hotel-beta",
            "Hotel Beta Lisbon",
            holder="Pat Doe",
            ticket_type="hotel",
            provider="Hotel Group",
            location_or_venue="Lisbon",
        ),
    ]
    provider = AsyncMock(
        return_value=SimpleNamespace(
            matches=[
                {"draft_index": 0, "ticket_id": "not-a-candidate"},
                {"draft_index": 0, "ticket_id": "hotel-alpha"},
                {"draft_index": 1, "ticket_id": "hotel-beta"},
                "malformed",
            ]
        )
    )
    monkeypatch.setattr(LLMService, "run_structured_extraction", provider)

    suggestions = await scanner.suggest_wallet_ticket_matches(
        drafts, candidates, AsyncMock()
    )
    assert suggestions == [{"draft_index": 1, "ticket_id": "hotel-beta"}]
    provider.assert_awaited_once()
    payload = json.loads(provider.call_args.kwargs["prompt"])
    assert [entry["draft_index"] for entry in payload["drafts"]] == [0, 1]


async def test_wallet_matcher_failure_returns_no_suggestion(monkeypatch):
    draft = scanner.TravelDocumentDraft(
        ticket_type="hotel", title="Hotel Alpha Madrid", metadata={}
    )
    candidate = _wallet_match_ticket(
        "hotel-alpha",
        "Hotel Alpha Madrid",
        holder=None,
        ticket_type="hotel",
        provider="Hotel Group",
    )
    monkeypatch.setattr(
        LLMService,
        "run_structured_extraction",
        AsyncMock(side_effect=RuntimeError("provider unavailable")),
    )

    assert (
        await scanner.suggest_wallet_ticket_matches([draft], [candidate], AsyncMock())
        == []
    )


async def test_wallet_matcher_skips_a_clear_deterministic_match(monkeypatch):
    draft = scanner.TravelDocumentDraft(
        ticket_type="hotel",
        title="Hotel Madrid",
        provider="Hotel Group",
        reference_code="BOOKING-1",
        start_time="2026-07-12T15:00:00",
        metadata={},
    )
    candidate = _wallet_match_ticket(
        "hotel-madrid",
        "Hotel Madrid",
        holder=None,
        ticket_type="hotel",
        provider="Hotel Group",
        reference_code="BOOKING-1",
        start_time="2026-07-12T15:00:00",
    )
    provider = AsyncMock()
    monkeypatch.setattr(LLMService, "run_structured_extraction", provider)

    assert (
        await scanner.suggest_wallet_ticket_matches([draft], [candidate], AsyncMock())
        == []
    )
    provider.assert_not_awaited()


@pytest.mark.parametrize("ticket_id,duplicate", [(None, True), ("existing", False)])
async def test_wallet_scan_skips_ai_matching_for_duplicates_and_attachment_scans(
    monkeypatch, ticket_id, duplicate
):
    trip = SimpleNamespace(start_date=None)
    user = SimpleNamespace(id="requester")
    draft = scanner.TravelDocumentDraft(
        ticket_type="hotel", title="Hotel Madrid", metadata={}
    )
    match_suggestions = AsyncMock(return_value=[])
    monkeypatch.setattr(
        tickets,
        "check_trip_access",
        AsyncMock(return_value=(trip, "organizer")),
    )
    monkeypatch.setattr(tickets, "get_ticket_model", AsyncMock())
    monkeypatch.setattr(
        tickets,
        "reject_duplicate_document",
        AsyncMock(
            side_effect=HTTPException(
                status_code=409, detail="wallet_duplicate_document"
            )
            if duplicate
            else None
        ),
    )
    monkeypatch.setattr(
        tickets,
        "SettingsService",
        SimpleNamespace(
            get_domain_settings=AsyncMock(return_value={"wallet_import_mode": "llm"})
        ),
    )
    monkeypatch.setattr(
        tickets,
        "scan_travel_document",
        AsyncMock(return_value=([draft], None)),
    )
    monkeypatch.setattr(tickets, "save_temp_upload", AsyncMock(return_value="upload"))
    monkeypatch.setattr(tickets, "list_tickets", AsyncMock(return_value=[]))
    monkeypatch.setattr(tickets, "suggest_wallet_ticket_matches", match_suggestions)

    call = tickets.scan_ticket(
        "trip",
        file=None,
        raw_text="Hotel Madrid",
        ticket_id=ticket_id,
        current_user=user,
        session=AsyncMock(),
    )
    if duplicate:
        with pytest.raises(HTTPException) as exc_info:
            await call
        assert exc_info.value.status_code == 409
    else:
        await call
        tickets.get_ticket_model.assert_awaited_once()
    match_suggestions.assert_not_awaited()
