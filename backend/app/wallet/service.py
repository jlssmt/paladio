import uuid
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.taste.taste_service import TasteService
from app.core.wallet_encryption import decrypt_wallet_secret, encrypt_wallet_secret
from app.db.models import (
    TripExpenseModel,
    TripModel,
    TripParticipantModel,
    TripTicketAttachmentModel,
    TripTicketModel,
    UserModel,
)
from app.schemas.ticket import (
    TripTicketAttachmentResponse,
    TripTicketCreate,
    TripTicketResponse,
    TripTicketScanUpdate,
    TripTicketUpdate,
    validate_type_metadata,
)
from app.services.wallet_storage import (
    calculate_sha256,
    delete_ticket_attachment_file,
    delete_ticket_attachments_files,
    get_temp_upload,
    promote_temp_uploads,
    save_ticket_attachment,
)

DUPLICATE_DOCUMENT = "wallet_duplicate_document"


def _comparable_datetime(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _ticket_is_visible(
    visibility: str, created_by: str | None, user_id: str | None
) -> bool:
    return visibility != "private" or not created_by or created_by == user_id


async def reject_duplicate_document(
    trip_id: str,
    user: UserModel | None,
    content: bytes,
    session: AsyncSession,
    *,
    ticket_id: str | None = None,
) -> None:
    stmt = (
        select(TripTicketModel.visibility, TripTicketModel.created_by)
        .join(TripTicketAttachmentModel)
        .where(
            TripTicketModel.trip_id == trip_id,
            TripTicketAttachmentModel.sha256 == calculate_sha256(content),
        )
    )
    if ticket_id is not None:
        stmt = stmt.where(TripTicketModel.id == ticket_id)
    user_id = user.id if user else None
    matches = await session.execute(stmt)
    if any(
        _ticket_is_visible(visibility, created_by, user_id)
        for visibility, created_by in matches
    ):
        raise HTTPException(status_code=409, detail=DUPLICATE_DOCUMENT)


async def check_trip_access(
    trip_id: str,
    user: UserModel | None,
    session: AsyncSession,
    require_write: bool = False,
) -> tuple[TripModel, str]:
    stmt = select(TripModel).where(TripModel.id == trip_id)
    res = await session.execute(stmt)
    trip = res.scalar_one_or_none()
    if not trip:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found"
        )

    # Determine role
    user_role = "viewer"
    if not user:
        # Anonymous user / local dev mode: allow access if trip has no owner or guest access
        if trip.user_id is None:
            user_role = "organizer"
        else:
            user_role = "viewer"
    elif user.id == trip.user_id:
        user_role = "organizer"
    else:
        # Check participants
        stmt_p = select(TripParticipantModel).where(
            TripParticipantModel.trip_id == trip_id,
            TripParticipantModel.user_id == user.id,
        )
        p_res = await session.execute(stmt_p)
        participant = p_res.scalar_one_or_none()
        if participant:
            user_role = participant.role
        elif trip.user_id is None:
            user_role = "organizer"
        else:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not a collaborator on this trip",
            )

    if require_write and user_role == "viewer":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Viewers have read-only access to tickets",
        )

    return trip, user_role


def serialize_attachment(
    attachment: TripTicketAttachmentModel,
) -> TripTicketAttachmentResponse:
    return TripTicketAttachmentResponse(
        id=attachment.id,
        ticket_id=attachment.ticket_id,
        filename=attachment.filename,
        mime_type=attachment.mime_type,
        size_bytes=attachment.size_bytes,
        sha256=attachment.sha256,
        created_at=(attachment.created_at or datetime.now(timezone.utc)).isoformat(),
    )


def serialize_ticket_model(ticket: TripTicketModel) -> TripTicketResponse:
    decrypted_access_code = decrypt_wallet_secret(ticket.access_code)
    decrypted_barcode = decrypt_wallet_secret(ticket.barcode_value)
    return TripTicketResponse(
        id=ticket.id,
        trip_id=ticket.trip_id,
        ticket_type=ticket.ticket_type,
        title=ticket.title,
        provider=ticket.provider,
        reference_code=ticket.reference_code,
        holder_name=ticket.holder_name,
        start_time=ticket.start_time.isoformat() if ticket.start_time else None,
        end_time=ticket.end_time.isoformat() if ticket.end_time else None,
        start_tz=ticket.start_tz,
        end_tz=ticket.end_tz,
        seat_or_room=ticket.seat_or_room,
        location_or_venue=ticket.location_or_venue,
        price=float(ticket.price) if ticket.price is not None else None,
        currency=ticket.currency or "EUR",
        expense_id=ticket.expense_id,
        status=ticket.status,
        access_code=decrypted_access_code,
        barcode_value=decrypted_barcode,
        barcode_format=ticket.barcode_format,
        metadata=ticket.ticket_metadata or {},
        notes=ticket.notes,
        source=ticket.source,
        source_ref=ticket.source_ref,
        user_modified=ticket.user_modified,
        visibility=ticket.visibility,
        holder_user_id=ticket.holder_user_id,
        created_by=ticket.created_by,
        pinned=ticket.pinned,
        drift=False,
        created_at=ticket.created_at.isoformat()
        if ticket.created_at
        else datetime.now(timezone.utc).isoformat(),
        updated_at=ticket.updated_at.isoformat()
        if ticket.updated_at
        else datetime.now(timezone.utc).isoformat(),
        attachments=[serialize_attachment(a) for a in (ticket.attachments or [])],
    )


async def list_tickets(
    trip_id: str,
    user: UserModel | None,
    ticket_type: str | None,
    status_filter: str | None,
    session: AsyncSession,
) -> list[TripTicketResponse]:
    await check_trip_access(trip_id, user, session, require_write=False)

    stmt = (
        select(TripTicketModel)
        .where(TripTicketModel.trip_id == trip_id)
        .order_by(
            TripTicketModel.pinned.desc(), TripTicketModel.start_time.asc().nulls_last()
        )
    )

    if ticket_type:
        stmt = stmt.where(TripTicketModel.ticket_type == ticket_type)
    if status_filter:
        stmt = stmt.where(TripTicketModel.status == status_filter)

    res = await session.execute(stmt)
    tickets = res.scalars().all()

    # Filter private tickets
    out: list[TripTicketResponse] = []
    current_uid = user.id if user else None
    for t in tickets:
        if not _ticket_is_visible(t.visibility, t.created_by, current_uid):
            continue
        out.append(serialize_ticket_model(t))

    return out


async def get_ticket(
    trip_id: str,
    ticket_id: str,
    user: UserModel | None,
    session: AsyncSession,
    *,
    require_write: bool = False,
) -> TripTicketResponse:
    await check_trip_access(trip_id, user, session, require_write=require_write)
    return serialize_ticket_model(
        await get_ticket_model(
            trip_id, ticket_id, user, session, for_update=require_write
        )
    )


async def get_ticket_model(
    trip_id: str,
    ticket_id: str,
    user: UserModel | None,
    session: AsyncSession,
    *,
    for_update: bool = False,
) -> TripTicketModel:
    stmt = select(TripTicketModel).where(
        TripTicketModel.id == ticket_id,
        TripTicketModel.trip_id == trip_id,
    )
    if for_update:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    res = await session.execute(stmt)
    ticket = res.scalar_one_or_none()
    if not ticket:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found"
        )

    current_uid = user.id if user else None
    if not _ticket_is_visible(ticket.visibility, ticket.created_by, current_uid):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found"
        )

    return ticket


async def _validate_expense_link(
    trip_id: str, expense_id: str | None, session: AsyncSession
) -> None:
    if expense_id is None:
        return
    expense = await session.scalar(
        select(TripExpenseModel.id)
        .where(TripExpenseModel.id == expense_id, TripExpenseModel.trip_id == trip_id)
        .with_for_update(read=True, key_share=True)
    )
    if expense is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Linked expense not found in this trip",
        )


async def create_ticket(
    trip_id: str,
    data: TripTicketCreate,
    user: UserModel | None,
    session: AsyncSession,
) -> TripTicketResponse:
    await check_trip_access(trip_id, user, session, require_write=True)
    await _validate_expense_link(trip_id, data.expense_id, session)

    ticket_id = str(uuid.uuid4())
    enc_access = encrypt_wallet_secret(data.access_code)
    enc_barcode = encrypt_wallet_secret(data.barcode_value)

    new_ticket = TripTicketModel(
        id=ticket_id,
        trip_id=trip_id,
        ticket_type=data.ticket_type,
        title=data.title,
        provider=data.provider,
        reference_code=data.reference_code,
        holder_name=data.holder_name,
        start_time=data.start_time,
        end_time=data.end_time,
        start_tz=data.start_tz,
        end_tz=data.end_tz,
        seat_or_room=data.seat_or_room,
        location_or_venue=data.location_or_venue,
        price=data.price,
        currency=data.currency or "EUR",
        expense_id=data.expense_id,
        status=data.status,
        access_code=enc_access,
        barcode_value=enc_barcode,
        barcode_format=data.barcode_format,
        ticket_metadata=data.metadata or {},
        notes=data.notes,
        source=data.source,
        source_ref=data.source_ref,
        user_modified=True if data.source != "itinerary" else False,
        visibility=data.visibility,
        holder_user_id=data.holder_user_id,
        created_by=user.id if user else None,
        pinned=data.pinned,
    )
    session.add(new_ticket)
    upload_ids = ([data.upload_id] if data.upload_id else []) + (data.upload_ids or [])
    if upload_ids:
        attachments = await promote_temp_uploads(
            upload_ids, trip_id, user.id if user else None, new_ticket.id, session
        )
        if attachments is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Scan upload unavailable. Scan the original file again before saving.",
            )
    else:
        await session.commit()
    await session.refresh(new_ticket)
    response = serialize_ticket_model(new_ticket)

    await TasteService.on_ticket_created(
        session=session,
        user_id=data.holder_user_id or (user.id if user else None),
        trip_id=trip_id,
        ticket=new_ticket,
        attribute_to_all_participants=not bool(data.holder_user_id),
    )

    return response


async def update_ticket(
    trip_id: str,
    ticket_id: str,
    data: TripTicketUpdate,
    user: UserModel | None,
    session: AsyncSession,
) -> TripTicketResponse:
    await check_trip_access(trip_id, user, session, require_write=True)

    ticket = await get_ticket_model(trip_id, ticket_id, user, session, for_update=True)

    update_dict = data.model_dump(exclude_unset=True)
    if "expense_id" in update_dict:
        await _validate_expense_link(trip_id, data.expense_id, session)
        ticket.expense_id = data.expense_id

    if "ticket_type" in update_dict and update_dict["ticket_type"] is not None:
        ticket.ticket_type = update_dict["ticket_type"]
    if "title" in update_dict and update_dict["title"] is not None:
        ticket.title = update_dict["title"]
    if "provider" in update_dict:
        ticket.provider = update_dict["provider"]
    if "reference_code" in update_dict:
        ticket.reference_code = update_dict["reference_code"]
    if "holder_name" in update_dict:
        ticket.holder_name = update_dict["holder_name"]
    if "start_time" in update_dict:
        ticket.start_time = update_dict["start_time"]
    if "end_time" in update_dict:
        ticket.end_time = update_dict["end_time"]
    if "start_tz" in update_dict:
        ticket.start_tz = update_dict["start_tz"]
    if "end_tz" in update_dict:
        ticket.end_tz = update_dict["end_tz"]
    if "seat_or_room" in update_dict:
        ticket.seat_or_room = update_dict["seat_or_room"]
    if "location_or_venue" in update_dict:
        ticket.location_or_venue = update_dict["location_or_venue"]
    if "price" in update_dict:
        ticket.price = update_dict["price"]
    if "currency" in update_dict and update_dict["currency"] is not None:
        ticket.currency = update_dict["currency"]
    if "status" in update_dict and update_dict["status"] is not None:
        ticket.status = update_dict["status"]
    if "access_code" in update_dict:
        ticket.access_code = encrypt_wallet_secret(update_dict["access_code"])
    if "barcode_value" in update_dict:
        ticket.barcode_value = encrypt_wallet_secret(update_dict["barcode_value"])
    if "barcode_format" in update_dict:
        ticket.barcode_format = update_dict["barcode_format"]
    if "metadata" in update_dict and update_dict["metadata"] is not None:
        ticket.ticket_metadata = validate_type_metadata(
            ticket.ticket_type, update_dict["metadata"]
        )
    if "notes" in update_dict:
        ticket.notes = update_dict["notes"]
    if "visibility" in update_dict and update_dict["visibility"] is not None:
        ticket.visibility = update_dict["visibility"]
    if "holder_user_id" in update_dict:
        ticket.holder_user_id = update_dict["holder_user_id"]
    if "pinned" in update_dict and update_dict["pinned"] is not None:
        ticket.pinned = update_dict["pinned"]

    ticket.user_modified = True
    await session.commit()
    await session.refresh(ticket)
    if ticket.status != "cancelled" and any(
        k in update_dict
        for k in ("provider", "price", "location_or_venue", "start_time", "metadata")
    ):
        await TasteService.on_ticket_created(
            session=session,
            user_id=ticket.holder_user_id or (user.id if user else None),
            trip_id=trip_id,
            ticket=ticket,
            attribute_to_all_participants=not bool(ticket.holder_user_id),
        )
    return serialize_ticket_model(ticket)


async def apply_ticket_scan(
    trip_id: str,
    ticket_id: str,
    data: TripTicketScanUpdate,
    user: UserModel | None,
    session: AsyncSession,
) -> TripTicketResponse:
    await check_trip_access(trip_id, user, session, require_write=True)
    ticket = await get_ticket_model(trip_id, ticket_id, user, session, for_update=True)
    upload = await get_temp_upload(data.upload_id, trip_id, user.id if user else None)
    if upload is None:
        raise HTTPException(
            status_code=404,
            detail="Scan upload unavailable. Scan the original file again before saving.",
        )

    allowed_metadata = {
        "flight": {"gate", "terminal", "boarding_time"},
        "transit": {"coach", "platform"},
        "hotel": {"wifi_ssid", "wifi_password"},
    }.get(ticket.ticket_type, set())
    if not data.metadata.keys() <= allowed_metadata or any(
        not value.strip() for value in data.metadata.values()
    ):
        raise HTTPException(status_code=422, detail="Invalid scanned ticket details.")

    current = serialize_ticket_model(ticket)
    fields = data.model_dump(
        include={
            "start_time",
            "end_time",
            "start_tz",
            "end_tz",
            "seat_or_room",
            "access_code",
            "barcode_value",
            "barcode_format",
            "price",
            "currency",
        },
        exclude_none=True,
    )
    existing = {}
    for key in fields:
        if key in {"start_time", "end_time"}:
            existing[key] = getattr(ticket, key)
        elif key == "price":
            existing[key] = ticket.price
        else:
            existing[key] = getattr(current, key)
    field_pairs = [(key, existing[key], value) for key, value in fields.items()]
    metadata_pairs = [
        (current.metadata.get(key), value) for key, value in data.metadata.items()
    ]
    pairs = [(old, new) for _, old, new in field_pairs] + metadata_pairs
    # One staged document may be attached to many tickets, but only once to each.
    attachment_id = str(
        uuid.uuid5(uuid.NAMESPACE_URL, f"paladio:wallet:{ticket_id}:{data.upload_id}")
    )
    attached = any(attachment.id == attachment_id for attachment in current.attachments)
    if attached and all(old == new for old, new in pairs):
        return current
    if not attached:
        await reject_duplicate_document(
            trip_id, user, upload[0], session, ticket_id=ticket_id
        )

    if data.expected_updated_at != current.updated_at:
        raise HTTPException(
            status_code=409,
            detail="Ticket changed. Scan again to review the latest details.",
        )

    if any(
        key in data.metadata and current.metadata.get(key)
        for key in ("wifi_ssid", "wifi_password")
    ):
        raise HTTPException(
            status_code=409,
            detail="Ticket changed. Scan again to review the latest details.",
        )

    if data.price is not None and ticket.expense_id:
        raise HTTPException(
            status_code=409,
            detail="Ticket price is linked to an expense. Edit that expense instead.",
        )

    next_start = data.start_time if data.start_time is not None else ticket.start_time
    next_end = data.end_time if data.end_time is not None else ticket.end_time
    if (
        next_start
        and next_end
        and _comparable_datetime(next_end) < _comparable_datetime(next_start)
    ):
        raise HTTPException(
            status_code=422,
            detail="end_time must be greater than or equal to start_time",
        )

    if data.barcode_format and not data.barcode_value:
        raise HTTPException(status_code=422, detail="Invalid scanned barcode details.")
    if (
        data.barcode_value
        and ticket.barcode_value
        and ticket.barcode_format
        and not data.barcode_format
    ):
        raise HTTPException(status_code=422, detail="Invalid scanned barcode details.")

    for key, value in fields.items():
        if key in {"access_code", "barcode_value"}:
            value = encrypt_wallet_secret(value)
        setattr(ticket, key, value)
    if data.metadata:
        ticket.ticket_metadata = {**current.metadata, **data.metadata}
    if fields or data.metadata:
        ticket.user_modified = True

    if attached:
        await session.commit()
    else:
        # Storage commits the attachment row and ticket edits in the same transaction.
        await save_ticket_attachment(
            ticket.id, *upload, session, attachment_id=attachment_id
        )
    await session.refresh(ticket)
    return serialize_ticket_model(ticket)


async def delete_ticket(
    trip_id: str,
    ticket_id: str,
    user: UserModel | None,
    session: AsyncSession,
) -> bool:
    await check_trip_access(trip_id, user, session, require_write=True)

    ticket = await get_ticket_model(trip_id, ticket_id, user, session, for_update=True)

    await delete_ticket_attachments_files(ticket_id, session)
    await session.delete(ticket)
    await session.commit()
    return True


async def get_attachment_file(
    trip_id: str,
    ticket_id: str,
    attachment_id: str,
    user: UserModel | None,
    session: AsyncSession,
) -> tuple[Path, str, str]:
    await check_trip_access(trip_id, user, session, require_write=False)

    stmt = select(TripTicketModel).where(
        TripTicketModel.id == ticket_id,
        TripTicketModel.trip_id == trip_id,
    )
    t_res = await session.execute(stmt)
    ticket = t_res.scalar_one_or_none()
    if not ticket:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found"
        )

    current_uid = user.id if user else None
    if not _ticket_is_visible(ticket.visibility, ticket.created_by, current_uid):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found"
        )

    att_stmt = select(TripTicketAttachmentModel).where(
        TripTicketAttachmentModel.id == attachment_id,
        TripTicketAttachmentModel.ticket_id == ticket_id,
    )
    att_res = await session.execute(att_stmt)
    attachment = att_res.scalar_one_or_none()
    if not attachment:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found"
        )

    file_path = Path(attachment.storage_path)
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="File on disk not found"
        )

    return file_path, attachment.filename, attachment.mime_type


async def delete_attachment(
    trip_id: str,
    ticket_id: str,
    attachment_id: str,
    user: UserModel | None,
    session: AsyncSession,
) -> None:
    await check_trip_access(trip_id, user, session, require_write=True)
    # Lock the owning ticket so concurrent ticket deletes cannot race this cleanup.
    await get_ticket_model(trip_id, ticket_id, user, session, for_update=True)

    stmt = (
        select(TripTicketAttachmentModel)
        .where(
            TripTicketAttachmentModel.id == attachment_id,
            TripTicketAttachmentModel.ticket_id == ticket_id,
        )
        .with_for_update()
    )
    res = await session.execute(stmt)
    attachment = res.scalar_one_or_none()
    if not attachment:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Attachment not found"
        )

    await session.delete(attachment)
    try:
        await session.commit()
    except Exception:
        await session.rollback()
        raise

    # Commit first so a failed file cleanup leaves only an orphaned byte file,
    # never an attachment row pointing at a missing download.
    delete_ticket_attachment_file(ticket_id, attachment)
