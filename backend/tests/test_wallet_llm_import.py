import json
from email.message import EmailMessage
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import UploadFile
from pydantic_ai.messages import ModelResponse, ToolCallPart, UserPromptPart
from pydantic_ai.models.function import FunctionModel

from app.api import tickets
from app.services import travel_document_scanner as scanner
from app.services.llm_service import LLMService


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
        current_user=None,
        session=session,
    )

    assert response.upload_id == "staged"
    session.commit.assert_not_awaited()
    if source == "rules":
        get_model.assert_not_awaited()
        assert len(response.drafts) == 1
    else:
        get_model.assert_awaited_once_with(session=session)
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
