import hashlib
import json
import logging
import os
import re
import shutil
import time
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.paths import resolve_runtime_data_dir
from app.db.models import TripTicketAttachmentModel

STORAGE_BASE_DIR = Path(
    os.getenv("WALLET_STORAGE_DIR")
    or (resolve_runtime_data_dir() / "wallet_attachments")
).resolve()
TEMP_STORAGE_DIR = (STORAGE_BASE_DIR / "temp").resolve()
TEMP_UPLOAD_MAX_AGE_SECONDS = 24 * 60 * 60
logger = logging.getLogger(__name__)

# Ensure directories exist
STORAGE_BASE_DIR.mkdir(parents=True, exist_ok=True)
TEMP_STORAGE_DIR.mkdir(parents=True, exist_ok=True)


def _safe_join(base_dir: str | Path, *parts: str) -> Path:
    """
    Safely join paths, rejecting traversal or empty/dot segments and enforcing
    that the resolved path remains strictly inside base_dir.
    """
    if not parts:
        raise ValueError("Path traversal attempt detected: empty path segment")
    base_path = os.path.realpath(str(base_dir))
    safe_parts: list[str] = []
    for raw_part in parts:
        if not isinstance(raw_part, str):
            raise ValueError("Path traversal attempt detected: invalid segment")
        stripped = raw_part.strip()
        if not stripped or stripped in (".", ".."):
            raise ValueError("Path traversal attempt detected: invalid segment")
        if "/" in stripped or "\\" in stripped:
            raise ValueError("Path traversal attempt detected: separator in segment")
        safe_name = os.path.basename(stripped)
        if not safe_name or safe_name in (".", ".."):
            raise ValueError("Path traversal attempt detected: invalid segment")
        safe_parts.append(safe_name)

    fullpath = os.path.realpath(os.path.join(base_path, *safe_parts))
    if not fullpath.startswith(base_path + os.sep):
        raise ValueError("Path traversal attempt detected")
    return Path(fullpath)


def calculate_sha256(data: bytes) -> str:
    h = hashlib.sha256()
    h.update(data)
    return h.hexdigest()


def _purge_stale_temp_uploads() -> None:
    # Confirmed and abandoned scans stay staged, so expired ones are purged or personal documents accumulate.
    cutoff = time.time() - TEMP_UPLOAD_MAX_AGE_SECONDS
    for entry in TEMP_STORAGE_DIR.iterdir():
        if entry.is_symlink() or not entry.is_dir():
            continue
        if entry.stat().st_mtime < cutoff:
            shutil.rmtree(entry, ignore_errors=True)


async def save_temp_upload(
    content: bytes, filename: str, mime_type: str, trip_id: str, uploader_id: str | None
) -> str:
    _purge_stale_temp_uploads()
    upload_id = str(uuid.uuid4())
    temp_dir = _safe_join(TEMP_STORAGE_DIR, upload_id)
    temp_dir.mkdir(parents=True, exist_ok=True)

    safe_name = os.path.basename((filename or "").strip()) or "upload.bin"
    if safe_name in (".", "..", "meta.json", "meta.txt", "payload.bin"):
        safe_name = "upload.bin"
    clean_mime = (
        re.sub(r"[\r\n\x00-\x1f\x7f]+", " ", mime_type or "").strip()
        or "application/octet-stream"
    )

    payload_path = _safe_join(temp_dir, "payload.bin")
    payload_path.write_bytes(content)

    meta_path = _safe_join(temp_dir, "meta.json")
    meta_path.write_text(
        json.dumps(
            {
                "mime_type": clean_mime,
                "filename": safe_name,
                "trip_id": trip_id,
                "uploader_id": uploader_id,
            }
        ),
        encoding="utf-8",
    )
    return upload_id


async def get_temp_upload(
    upload_id: str, trip_id: str, uploader_id: str | None
) -> tuple[bytes, str, str] | None:
    try:
        temp_dir = _safe_join(TEMP_STORAGE_DIR, upload_id)
    except ValueError:
        return None

    if not temp_dir.exists() or not temp_dir.is_dir():
        return None

    meta_json_path = _safe_join(temp_dir, "meta.json")
    if meta_json_path.exists():
        try:
            meta = json.loads(meta_json_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(meta, dict) or (
            meta.get("trip_id") != trip_id or meta.get("uploader_id") != uploader_id
        ):
            return None
        mime_type = str(meta.get("mime_type") or "application/octet-stream")
        safe_filename = os.path.basename(str(meta.get("filename") or "document"))
        file_path = _safe_join(temp_dir, "payload.bin")
        if not file_path.exists():
            return None
        return file_path.read_bytes(), safe_filename, mime_type

    return None


async def delete_temp_upload(
    upload_id: str, trip_id: str, uploader_id: str | None
) -> bool:
    """Deletes a staged upload after verifying it belongs to this trip and user."""
    try:
        temp_dir = _safe_join(TEMP_STORAGE_DIR, upload_id)
    except ValueError:
        return False

    if not temp_dir.exists() or not temp_dir.is_dir():
        return False

    meta_json_path = _safe_join(temp_dir, "meta.json")
    try:
        meta = json.loads(meta_json_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(meta, dict) or (
        meta.get("trip_id") != trip_id or meta.get("uploader_id") != uploader_id
    ):
        return False

    shutil.rmtree(temp_dir, ignore_errors=True)
    return True


async def promote_temp_upload(
    upload_id: str,
    trip_id: str,
    uploader_id: str | None,
    ticket_id: str,
    session: AsyncSession,
) -> TripTicketAttachmentModel | None:
    temp_data = await get_temp_upload(upload_id, trip_id, uploader_id)
    if not temp_data:
        return None
    # Copy, not move: one scan can back several tickets, so the staged file stays until it expires.
    return await save_ticket_attachment(ticket_id, *temp_data, session)


async def promote_temp_uploads(
    upload_ids: list[str],
    trip_id: str,
    uploader_id: str | None,
    ticket_id: str,
    session: AsyncSession,
) -> list[TripTicketAttachmentModel] | None:
    attachments: list[TripTicketAttachmentModel] = []
    try:
        uploads = [
            await get_temp_upload(upload_id, trip_id, uploader_id)
            for upload_id in upload_ids
        ]
        if any(upload is None for upload in uploads):
            await session.rollback()
            return None

        for upload in uploads:
            assert upload is not None
            attachments.append(
                await save_ticket_attachment(ticket_id, *upload, session, commit=False)
            )
        await session.commit()
        return attachments
    except Exception:
        await session.rollback()
        for attachment in attachments:
            Path(attachment.storage_path).unlink(missing_ok=True)
        raise


async def save_ticket_attachment(
    ticket_id: str,
    content: bytes,
    filename: str,
    mime_type: str,
    session: AsyncSession,
    *,
    attachment_id: str | None = None,
    commit: bool = True,
) -> TripTicketAttachmentModel:
    sha = calculate_sha256(content)
    size_bytes = len(content)

    ticket_dir = _safe_join(STORAGE_BASE_DIR, ticket_id)
    ticket_dir.mkdir(parents=True, exist_ok=True)

    att_id = attachment_id or str(uuid.uuid4())
    final_path = _safe_join(ticket_dir, att_id)

    attachment = TripTicketAttachmentModel(
        id=att_id,
        ticket_id=ticket_id,
        filename=os.path.basename(filename.replace("\\", "/")).strip() or "upload",
        mime_type=mime_type,
        size_bytes=size_bytes,
        sha256=sha,
        storage_path=str(final_path),
    )
    try:
        final_path.write_bytes(content)
        session.add(attachment)
        if commit:
            await session.commit()
    except Exception:
        final_path.unlink(missing_ok=True)
        raise
    return attachment


def delete_ticket_attachment_file(
    ticket_id: str, attachment: TripTicketAttachmentModel
) -> None:
    expected_path = STORAGE_BASE_DIR / ticket_id / attachment.id
    try:
        ticket_dir = _safe_join(STORAGE_BASE_DIR, ticket_id)
        file_path = _safe_join(ticket_dir, attachment.id)
        if (
            ticket_dir == TEMP_STORAGE_DIR
            or ticket_dir != STORAGE_BASE_DIR / ticket_id
            or file_path != expected_path
            or Path(attachment.storage_path).resolve() != expected_path
        ):
            logger.error(
                "Refusing to delete attachment file outside its ticket directory: %s",
                attachment.id,
            )
            return
        file_path.unlink(missing_ok=True)
    except (OSError, RuntimeError, TypeError, ValueError):
        logger.exception("Could not clean up attachment file %s", attachment.id)


async def delete_ticket_attachments_files(
    ticket_id: str, session: AsyncSession
) -> None:
    stmt = select(TripTicketAttachmentModel).where(
        TripTicketAttachmentModel.ticket_id == ticket_id
    )
    res = await session.execute(stmt)
    attachments = res.scalars().all()
    base_path = os.path.realpath(str(STORAGE_BASE_DIR))
    for att in attachments:
        try:
            if att.storage_path:
                norm_path = os.path.realpath(att.storage_path)
                if norm_path.startswith(base_path + os.sep):
                    p = Path(norm_path)
                    if p.exists() and p.is_file():
                        p.unlink()
        except Exception:
            pass

    try:
        ticket_dir = _safe_join(STORAGE_BASE_DIR, ticket_id)
        if ticket_dir.exists() and ticket_dir.is_dir():
            shutil.rmtree(ticket_dir, ignore_errors=True)
    except ValueError:
        pass
