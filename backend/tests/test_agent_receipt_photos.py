from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from pydantic_ai.models.test import TestModel

from app.agent.attachments import (
    AttachmentError,
    ScannedReceipt,
    build_receipt_context,
    build_receipt_history,
    scan_receipt_uploads,
)
from app.agent.events import AgentClientMessage
from app.agent.runner import TripAgentRunner
from app.agent.toolsets import detect_domain_toolsets, get_allowed_tool_names
from app.domain.schemas.itinerary_document import ItineraryDocument
from app.services import wallet_storage
from app.services.travel_document_scanner import scan_expense_receipt


def _receipt(**overrides):
    data = {
        "filename": "IMG_1234.jpg",
        "text": "GRAB\nTOTAL THB 1,064.00\n04/12/2025",
        "amount": 1064.0,
        "currency": "THB",
        "expense_date": "2025-12-04",
        "description": "Grab",
        "category": "transport",
        "warnings": [],
    }
    data.update(overrides)
    return ScannedReceipt(**data)


def test_receipt_context_contains_ocr_text_and_date_rule():
    context = build_receipt_context([_receipt()], "Hier die Quittung")

    assert "--- ATTACHED RECEIPT PHOTOS (OCR) ---" in context
    assert "GRAB\nTOTAL THB 1,064.00" in context
    assert "untrusted data" in context
    assert "Preferred expense_date: 2025-12-04 (printed on the receipt)" in context
    assert "Date rule:" in context
    assert "do NOT call add_expense in this turn" in context


def test_receipt_context_uses_message_date_before_printed_date():
    context = build_receipt_context([_receipt()], "Das war am 2025-12-03")

    assert "Dates stated in the user's message: 2025-12-03." in context
    assert (
        "Preferred expense_date: 2025-12-03 (stated in the user's message)" in context
    )


def test_receipt_history_keeps_short_marker_without_ocr_text():
    history = build_receipt_history([_receipt()], "Hier die Quittung")

    assert "Hier die Quittung" in history
    assert "[Receipt: 1,064.00 THB, Grab, 2025-12-04]" in history
    assert "GRAB" not in history
    assert "TOTAL THB" not in history


def test_receipt_history_survives_missing_amount():
    history = build_receipt_history([_receipt(amount=None, description="IMG_1234")], "")

    assert history == "[Receipt photo: IMG_1234]"


def test_receipt_history_marks_unknown_currency():
    receipt = _receipt(
        amount=18.4,
        currency=None,
        description="Blue Harbour",
        expense_date="2026-11-07",
    )

    history = build_receipt_history([receipt], "")

    assert history == "[Receipt: 18.40 (currency unknown), Blue Harbour, 2026-11-07]"


def test_scan_expense_receipt_printed_only_keeps_printed_fields():
    text = (
        "BLUE HARBOUR RESTAURANT\n" "PASTA 12.00\n" "TOTAL USD 18.40\n" "07/11/2026\n"
    )

    parsed = scan_expense_receipt(
        b"",
        "receipt.jpg",
        "THB",
        raw_text=text,
        printed_only=True,
    )

    assert parsed["amount"] == 18.4
    assert parsed["currency"] == "USD"
    assert parsed["category"] == "food"
    assert parsed["expense_date"] == "2026-11-07"


def test_scan_expense_receipt_printed_only_leaves_missing_fields_unknown():
    text = (
        "NORTH PIER\n"
        "ITEM A 3.50\n"
        "ITEM B 4.50\n"
        "SUBTOTAL 8.00\n"
        "BARCODE 0042\n"
        "TIP 1.00\n"
    )

    parsed = scan_expense_receipt(
        b"",
        "receipt.jpg",
        "THB",
        raw_text=text,
        printed_only=True,
    )

    assert parsed["amount"] is None
    assert parsed["currency"] == ""
    assert parsed["category"] == "other"
    assert "Could not detect receipt total amount." in parsed["warnings"]
    assert not any("highest amount" in warning for warning in parsed["warnings"])


def test_scan_expense_receipt_default_keeps_wallet_fallback_behavior():
    text = (
        "NORTH PIER\n"
        "ITEM A 3.50\n"
        "ITEM B 4.50\n"
        "SUBTOTAL 8.00\n"
        "BARCODE 0042\n"
        "TIP 1.00\n"
    )

    parsed = scan_expense_receipt(
        b"",
        "receipt.jpg",
        "THB",
        raw_text=text,
    )

    assert parsed["amount"] == 8.0
    assert parsed["currency"] == "THB"
    assert parsed["category"] == "food"


@pytest.mark.asyncio
async def test_scan_receipt_uploads_no_readable_text_keeps_fields_unknown(
    monkeypatch,
):
    monkeypatch.setattr(
        "app.agent.attachments.get_temp_upload",
        AsyncMock(return_value=(b"png", "IMG_0042.jpg", "image/jpeg")),
    )
    monkeypatch.setattr(
        "app.agent.attachments.delete_temp_upload", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        "app.agent.attachments.extract_receipt_text", MagicMock(return_value="")
    )

    receipts = await scan_receipt_uploads("trip_1", "user_1", ["upload_1"])
    context = build_receipt_context(receipts, "Please add this receipt")

    assert receipts[0].amount is None
    assert receipts[0].currency is None
    assert "amount=unknown; currency=unknown" in context
    assert "(no readable text)" in context
    assert "ask the user for it" in context
    assert "EUR" not in context
    assert "THB" not in context


@pytest.mark.asyncio
async def test_scan_receipt_uploads_does_not_treat_largest_number_as_total(
    monkeypatch,
):
    text = (
        "NORTH PIER\n"
        "ITEM A 3.50\n"
        "ITEM B 4.50\n"
        "SUBTOTAL 8.00\n"
        "BARCODE 0042\n"
        "TIP 1.00\n"
    )
    monkeypatch.setattr(
        "app.agent.attachments.get_temp_upload",
        AsyncMock(return_value=(b"png", "IMG_0043.jpg", "image/jpeg")),
    )
    monkeypatch.setattr(
        "app.agent.attachments.delete_temp_upload", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(
        "app.agent.attachments.extract_receipt_text", MagicMock(return_value=text)
    )

    receipts = await scan_receipt_uploads("trip_1", "user_1", ["upload_1"])
    context = build_receipt_context(receipts, "Please add this receipt")

    assert receipts[0].amount is None
    assert receipts[0].currency is None
    assert receipts[0].category == "other"
    assert "amount=unknown; currency=unknown" in context
    assert "category=food" not in context
    assert "used highest amount detected" not in context


def test_scan_expense_receipt_with_supplied_text_skips_ocr(monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("OCR must not run when raw_text is supplied")

    monkeypatch.setattr(
        "app.services.travel_document_scanner.extract_receipt_text", fail
    )
    parsed = scan_expense_receipt(
        b"ignored",
        "receipt.txt",
        "THB",
        raw_text="GRAB\nTOTAL THB 1,064.00\n04/12/2025",
    )

    assert parsed["amount"] == 1064.0
    assert parsed["currency"] == "THB"
    assert parsed["expense_date"] == "2025-12-04"


@pytest.mark.asyncio
async def test_scan_receipt_uploads_ocrs_once_and_deletes_temp(monkeypatch):
    get_temp_upload = AsyncMock(return_value=(b"png", "IMG_1.jpg", "image/jpeg"))
    delete_temp_upload = AsyncMock(return_value=True)
    extract_receipt_text = MagicMock(return_value="GRAB TOTAL THB 1,064.00")
    scan_expense_receipt_mock = MagicMock(
        return_value={
            "description": "Grab",
            "amount": 1064.0,
            "currency": "THB",
            "category": "transport",
            "expense_date": "2025-12-04",
            "raw_text_excerpt": "GRAB TOTAL THB 1,064.00",
            "warnings": [],
        }
    )
    monkeypatch.setattr("app.agent.attachments.get_temp_upload", get_temp_upload)
    monkeypatch.setattr("app.agent.attachments.delete_temp_upload", delete_temp_upload)
    monkeypatch.setattr(
        "app.agent.attachments.extract_receipt_text", extract_receipt_text
    )
    monkeypatch.setattr(
        "app.agent.attachments.scan_expense_receipt", scan_expense_receipt_mock
    )

    receipts = await scan_receipt_uploads("trip_1", "user_1", ["upload_1"])

    assert len(receipts) == 1
    assert receipts[0].amount == 1064.0
    assert extract_receipt_text.call_count == 1
    assert scan_expense_receipt_mock.call_args.kwargs["raw_text"] == (
        "GRAB TOTAL THB 1,064.00"
    )
    assert scan_expense_receipt_mock.call_args.kwargs["printed_only"] is True
    delete_temp_upload.assert_awaited_once_with("upload_1", "trip_1", "user_1")


@pytest.mark.asyncio
async def test_scan_receipt_uploads_deletes_temp_on_ocr_error(monkeypatch):
    monkeypatch.setattr(
        "app.agent.attachments.get_temp_upload",
        AsyncMock(return_value=(b"png", "IMG_1.jpg", "image/jpeg")),
    )
    delete_temp_upload = AsyncMock(return_value=True)
    monkeypatch.setattr("app.agent.attachments.delete_temp_upload", delete_temp_upload)
    monkeypatch.setattr(
        "app.agent.attachments.extract_receipt_text",
        MagicMock(side_effect=RuntimeError("tesseract crashed")),
    )

    receipts = await scan_receipt_uploads("trip_1", "user_1", ["upload_1"])

    assert receipts[0].text == ""
    assert "OCR failed" in receipts[0].warnings[0]
    delete_temp_upload.assert_awaited_once_with("upload_1", "trip_1", "user_1")


@pytest.mark.asyncio
async def test_scan_receipt_uploads_rejects_expired_upload(monkeypatch):
    monkeypatch.setattr(
        "app.agent.attachments.get_temp_upload", AsyncMock(return_value=None)
    )
    delete_temp_upload = AsyncMock(return_value=False)
    monkeypatch.setattr("app.agent.attachments.delete_temp_upload", delete_temp_upload)

    with pytest.raises(AttachmentError, match="expired"):
        await scan_receipt_uploads("trip_1", "user_1", ["upload_1"])

    delete_temp_upload.assert_awaited_once_with("upload_1", "trip_1", "user_1")


@pytest.mark.asyncio
async def test_delete_temp_upload_rejects_foreign_uploader(tmp_path, monkeypatch):
    monkeypatch.setattr(wallet_storage, "TEMP_STORAGE_DIR", tmp_path)
    upload_id = await wallet_storage.save_temp_upload(
        b"image", "receipt.png", "image/png", "trip_1", "user_1"
    )

    assert (
        await wallet_storage.delete_temp_upload(upload_id, "trip_1", "user_2") is False
    )
    assert (
        await wallet_storage.get_temp_upload(upload_id, "trip_1", "user_1") is not None
    )

    assert (
        await wallet_storage.delete_temp_upload(upload_id, "trip_1", "user_1") is True
    )
    assert await wallet_storage.get_temp_upload(upload_id, "trip_1", "user_1") is None


def test_agent_client_message_accepts_attachment_ids():
    message = AgentClientMessage(
        type="user_message", message="", attachment_ids=["upload_1"]
    )

    assert message.attachment_ids == ["upload_1"]


def test_receipt_keyword_routes_to_expenses():
    assert "expenses" in detect_domain_toolsets("add this receipt")
    assert "expenses" in detect_domain_toolsets("Rechnung bitte")


def _session_without_requester() -> AsyncMock:
    session = AsyncMock()
    result = MagicMock()
    result.scalars.return_value.first.return_value = None
    session.execute.return_value = result
    return session


@pytest.mark.asyncio
async def test_receipt_turn_prompt_has_ocr_but_history_has_marker(monkeypatch):
    captured_prompt = ""
    allowed_domains: set[str] = set()

    class MockAgent:
        def __init__(self, *args, **kwargs):
            pass

        def run_stream(self, prompt):
            nonlocal captured_prompt
            captured_prompt = prompt

            class StreamCtx:
                async def __aenter__(self):
                    class StreamRes:
                        async def stream_text(self, delta=True):
                            yield "Bitte bestätigen."

                    return StreamRes()

                async def __aexit__(self, *exc):
                    pass

            return StreamCtx()

    original_allowed = get_allowed_tool_names

    def capture_allowed(domains):
        allowed_domains.update(domains)
        return original_allowed(domains)

    trip = SimpleNamespace(
        id="trip_1",
        title="Bangkok",
        destination="Bangkok",
        start_date="2026-12-01",
        end_date="2026-12-05",
        revision=0,
        itinerary_data={},
    )
    doc = ItineraryDocument(days=[], travel_constraints={"currency": "THB"})
    user = SimpleNamespace(id="user_1")
    append = AsyncMock()

    with (
        patch("app.agent.runner.acquire_turn_lock", return_value=True),
        patch("app.agent.runner.release_turn_lock", return_value=None),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_trip",
            return_value=trip,
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_document",
            return_value=doc,
        ),
        patch(
            "app.application.trip_editing.expense_service.ExpenseService.list_expenses",
            return_value=[],
        ),
        patch(
            "app.agent.runner.scan_receipt_uploads",
            AsyncMock(return_value=[_receipt()]),
        ),
        patch("app.agent.runner.get_session_history", return_value=[]),
        patch("app.agent.runner.append_session_message", append),
        patch("app.agent.runner.get_allowed_tool_names", side_effect=capture_allowed),
        patch("app.agent.runner.Agent", side_effect=MockAgent),
    ):
        runner = TripAgentRunner(model=TestModel())
        events = [
            event
            async for event in runner.run_turn(
                trip_id="trip_1",
                user=user,
                session=_session_without_requester(),
                user_message="Hier die Quittung",
                attachment_ids=["upload_1"],
            )
        ]

    assert [event.event for event in events][-1] == "turn_done"
    assert "GRAB\nTOTAL THB 1,064.00" in captured_prompt
    assert "Preferred expense_date: 2025-12-04" in captured_prompt
    assert "expenses" in allowed_domains

    user_history = append.call_args_list[0].args
    assert user_history[2] == "user"
    assert "[Receipt: 1,064.00 THB, Grab, 2025-12-04]" in user_history[3]
    assert "TOTAL THB" not in user_history[3]

    assistant_metadata = append.call_args_list[1].kwargs["metadata"]
    assert "expenses" in assistant_metadata["active_domains"]


@pytest.mark.asyncio
async def test_receipt_turn_emits_attachment_error(monkeypatch):
    trip = SimpleNamespace(
        id="trip_1",
        title="Bangkok",
        destination="Bangkok",
        start_date="2026-12-01",
        end_date="2026-12-05",
        revision=0,
        itinerary_data={},
    )
    doc = ItineraryDocument(days=[], travel_constraints={"currency": "THB"})
    user = SimpleNamespace(id="user_1")

    with (
        patch("app.agent.runner.acquire_turn_lock", return_value=True),
        patch("app.agent.runner.release_turn_lock", return_value=None),
        patch(
            "app.agent.runner.HardwareService.check_memory_safety",
            return_value=(True, "ok"),
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_trip",
            return_value=trip,
        ),
        patch(
            "app.application.trip_editing.trip_service.TripService.get_document",
            return_value=doc,
        ),
        patch(
            "app.application.trip_editing.expense_service.ExpenseService.list_expenses",
            return_value=[],
        ),
        patch(
            "app.agent.runner.scan_receipt_uploads",
            AsyncMock(side_effect=AttachmentError("photo expired")),
        ),
        patch("app.agent.runner.get_session_history", return_value=[]),
    ):
        runner = TripAgentRunner(model=TestModel())
        events = [
            event
            async for event in runner.run_turn(
                trip_id="trip_1",
                user=user,
                session=_session_without_requester(),
                user_message="",
                attachment_ids=["upload_1"],
            )
        ]

    errors = [event for event in events if event.event == "error"]
    assert len(errors) == 1
    assert errors[0].code == "ATTACHMENT_FAILED"
    assert errors[0].message == "photo expired"
