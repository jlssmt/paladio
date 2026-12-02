from __future__ import annotations

from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from starlette.datastructures import Headers, UploadFile

from app.agent.api import upload_trip_agent_attachment
from app.core.access import TripAccessLevel

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"0" * 16


def _upload(content: bytes, filename: str = "IMG_1234.png") -> UploadFile:
    return UploadFile(
        file=BytesIO(content),
        filename=filename,
        headers=Headers({"content-type": "image/png"}),
    )


@pytest.mark.asyncio
async def test_upload_agent_attachment_stages_receipt(monkeypatch):
    save_temp_upload = AsyncMock(return_value="upload_1")
    assert_access = AsyncMock()
    monkeypatch.setattr("app.agent.api.save_temp_upload", save_temp_upload)
    monkeypatch.setattr("app.agent.api.assert_trip_access", assert_access)

    result = await upload_trip_agent_attachment(
        trip_id="trip_1",
        file=_upload(PNG_BYTES),
        current_user=SimpleNamespace(id="user_1"),
        db=AsyncMock(),
    )

    assert result == {"upload_id": "upload_1"}
    assert_access.assert_awaited_once()
    assert assert_access.call_args.args[2] == TripAccessLevel.EDITOR
    save_temp_upload.assert_awaited_once_with(
        PNG_BYTES, "IMG_1234.png", "image/png", "trip_1", "user_1"
    )


@pytest.mark.asyncio
async def test_upload_agent_attachment_rejects_empty_large_and_non_image(
    monkeypatch,
):
    monkeypatch.setattr("app.agent.api.assert_trip_access", AsyncMock())
    monkeypatch.setattr("app.agent.api.save_temp_upload", AsyncMock())

    with pytest.raises(HTTPException) as empty:
        await upload_trip_agent_attachment(
            trip_id="trip_1",
            file=_upload(b""),
            current_user=SimpleNamespace(id="user_1"),
            db=AsyncMock(),
        )
    assert empty.value.status_code == 400

    monkeypatch.setattr("app.agent.api.MAX_FILE_SIZE", 10)
    with pytest.raises(HTTPException) as too_large:
        await upload_trip_agent_attachment(
            trip_id="trip_1",
            file=_upload(b"\x89PNG\r\n\x1a\n" + b"0" * 11),
            current_user=SimpleNamespace(id="user_1"),
            db=AsyncMock(),
        )
    assert too_large.value.status_code == 413

    monkeypatch.undo()
    monkeypatch.setattr("app.agent.api.assert_trip_access", AsyncMock())
    with pytest.raises(HTTPException) as wrong_type:
        await upload_trip_agent_attachment(
            trip_id="trip_1",
            file=_upload(b"GRAB TOTAL THB 1,064.00", "receipt.txt"),
            current_user=SimpleNamespace(id="user_1"),
            db=AsyncMock(),
        )
    assert wrong_type.value.status_code == 415
