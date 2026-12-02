import logging
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_optional_user
from app.db.models import UserModel
from app.db.session import get_db
from app.schemas.ticket import (
    AttractionSuggestion,
    ScanResponse,
    TripTicketAttachmentResponse,
    TripTicketCreate,
    TripTicketResponse,
    TripTicketScanUpdate,
    TripTicketsListResponse,
    TripTicketUpdate,
)
from app.services.settings_service import SettingsService
from app.services.travel_document_scanner import (
    MAX_FILE_SIZE,
    detect_magic_type,
    scan_travel_document,
    suggest_wallet_ticket_matches,
)
from app.services.wallet_storage import save_temp_upload, save_ticket_attachment
from app.wallet.seeding import extract_itinerary_seeds, sync_trip_tickets
from app.wallet.service import (
    apply_ticket_scan,
    check_trip_access,
    create_ticket,
    delete_attachment,
    delete_ticket,
    get_attachment_file,
    get_ticket,
    get_ticket_model,
    list_tickets,
    reject_duplicate_document,
    serialize_attachment,
    update_ticket,
)

logger = logging.getLogger(__name__)

router = APIRouter()


async def read_wallet_upload(file: UploadFile) -> bytes:
    content = await file.read(MAX_FILE_SIZE + 1)
    if len(content) > MAX_FILE_SIZE:
        raise HTTPException(
            status_code=413, detail="File exceeds maximum size limit of 10 MB."
        )
    if not content:
        raise HTTPException(status_code=400, detail="The uploaded file is empty.")
    return content


def attachment_media_type(content: bytes) -> str:
    mime_type = detect_magic_type(content)
    if mime_type is None:
        raise HTTPException(status_code=415, detail="Unsupported file format.")
    return mime_type


@router.get(
    "/{trip_id}/tickets",
    response_model=list[TripTicketResponse] | TripTicketsListResponse,
    summary="List tickets for a trip",
)
async def get_trip_tickets(
    trip_id: str,
    ticket_type: str | None = Query(None, alias="type"),
    status_filter: str | None = Query(None, alias="status"),
    include: str | None = Query(None),
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    tickets = await list_tickets(
        trip_id, current_user, ticket_type, status_filter, session
    )

    if include == "suggestions":
        trip, _ = await check_trip_access(
            trip_id, current_user, session, require_write=False
        )
        _, suggestions = extract_itinerary_seeds(trip)
        return TripTicketsListResponse(
            tickets=tickets,
            suggestions=suggestions,
            has_drift=any(t.drift for t in tickets),
        )

    return tickets


@router.get(
    "/{trip_id}/tickets/suggestions",
    response_model=list[AttractionSuggestion],
    summary="Get non-persisted attraction ticket suggestions from itinerary",
)
async def get_ticket_suggestions(
    trip_id: str,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    trip, _ = await check_trip_access(
        trip_id, current_user, session, require_write=False
    )
    _, suggestions = extract_itinerary_seeds(trip)
    return suggestions


@router.post(
    "/{trip_id}/tickets",
    response_model=TripTicketResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Create a ticket manually or from confirmed scan draft",
)
async def create_trip_ticket(
    trip_id: str,
    ticket_in: TripTicketCreate,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    return await create_ticket(trip_id, ticket_in, current_user, session)


@router.get(
    "/{trip_id}/tickets/{ticket_id}",
    response_model=TripTicketResponse,
    summary="Get single ticket",
)
async def get_single_ticket(
    trip_id: str,
    ticket_id: str,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    return await get_ticket(trip_id, ticket_id, current_user, session)


@router.put(
    "/{trip_id}/tickets/{ticket_id}",
    response_model=TripTicketResponse,
    summary="Update an existing ticket",
)
async def update_trip_ticket(
    trip_id: str,
    ticket_id: str,
    ticket_in: TripTicketUpdate,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    return await update_ticket(trip_id, ticket_id, ticket_in, current_user, session)


@router.post(
    "/{trip_id}/tickets/{ticket_id}/scan-update",
    response_model=TripTicketResponse,
    summary="Apply reviewed scan details and attach the source document",
)
async def update_ticket_from_scan(
    trip_id: str,
    ticket_id: str,
    ticket_in: TripTicketScanUpdate,
    current_user: Annotated[UserModel | None, Depends(get_optional_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
):
    return await apply_ticket_scan(trip_id, ticket_id, ticket_in, current_user, session)


@router.delete(
    "/{trip_id}/tickets/{ticket_id}",
    status_code=status.HTTP_200_OK,
    summary="Delete ticket and associated attachment files",
)
async def delete_trip_ticket(
    trip_id: str,
    ticket_id: str,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    await delete_ticket(trip_id, ticket_id, current_user, session)
    return {"status": "success", "message": "Ticket deleted"}


@router.post(
    "/{trip_id}/tickets/sync",
    summary="Idempotently reconcile tickets with trip itinerary_data",
)
async def sync_tickets_from_itinerary(
    trip_id: str,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    trip, _ = await check_trip_access(
        trip_id, current_user, session, require_write=True
    )
    res = await sync_trip_tickets(trip, session)
    tickets = await list_tickets(trip_id, current_user, None, None, session)
    return {
        "status": "success",
        "created_count": res["created_count"],
        "updated_count": res["updated_count"],
        "has_drift": res["has_drift"],
        "tickets": tickets,
    }


@router.post(
    "/{trip_id}/tickets/scan",
    response_model=ScanResponse,
    summary="Scan document file or raw text to generate unpersisted ticket drafts",
)
async def scan_ticket(
    trip_id: str,
    file: UploadFile | None = File(None),
    raw_text: str | None = Form(None),
    ticket_id: str | None = Form(None),
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    trip, _ = await check_trip_access(
        trip_id, current_user, session, require_write=True
    )
    if ticket_id is not None:
        await get_ticket_model(trip_id, ticket_id, current_user, session)

    content: bytes
    filename = "document.txt"
    mime_type = "text/plain"

    if file:
        content = await read_wallet_upload(file)
        filename = file.filename or "upload"
        mime_type = attachment_media_type(content)
    elif raw_text and raw_text.strip():
        content = raw_text.encode("utf-8")
        filename = "pasted_text.txt"
        mime_type = "text/plain"
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Must provide an uploaded file or raw text to scan",
        )

    await reject_duplicate_document(
        trip_id, current_user, content, session, ticket_id=ticket_id
    )

    # Resolve trip start year for Julian date resolution
    trip_year = 2026
    if trip.start_date:
        try:
            trip_year = int(trip.start_date[:4])
        except Exception:
            pass

    try:
        settings = await SettingsService.get_domain_settings(session, "swarm")
        drafts, excerpt = await scan_travel_document(
            content,
            filename,
            trip_year,
            llm_session=session if settings["wallet_import_mode"] == "llm" else None,
        )
        ticket_suggestions = []
        if ticket_id is None and settings["wallet_import_mode"] == "llm":
            try:
                visible_tickets = await list_tickets(
                    trip_id, current_user, None, None, session
                )
                ticket_suggestions = await suggest_wallet_ticket_matches(
                    drafts, visible_tickets, session
                )
            except Exception:
                logger.exception("Could not generate advisory Wallet ticket matches")
    except ValueError as e:
        err_msg = str(e)
        if "maximum size limit" in err_msg:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=err_msg
            )
        if "Unsupported file format" in err_msg:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, detail=err_msg
            )
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err_msg)
    except Exception as e:
        logger.error(f"Error scanning document: {e}")
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Failed to scan document: {e}",
        )

    # Stage upload in temp storage
    upload_id = await save_temp_upload(
        content, filename, mime_type, trip_id, current_user.id if current_user else None
    )

    return ScanResponse(
        drafts=drafts,
        upload_id=upload_id,
        raw_text_excerpt=excerpt,
        ticket_suggestions=ticket_suggestions,
    )


@router.post(
    "/{trip_id}/tickets/{ticket_id}/attachments",
    response_model=TripTicketAttachmentResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Upload an attachment to an existing ticket",
)
async def upload_ticket_attachment(
    trip_id: str,
    ticket_id: str,
    file: Annotated[UploadFile, File()],
    current_user: Annotated[UserModel | None, Depends(get_optional_user)],
    session: Annotated[AsyncSession, Depends(get_db)],
):
    await get_ticket(trip_id, ticket_id, current_user, session, require_write=True)
    content = await read_wallet_upload(file)
    await reject_duplicate_document(
        trip_id, current_user, content, session, ticket_id=ticket_id
    )
    attachment = await save_ticket_attachment(
        ticket_id,
        content,
        file.filename or "upload",
        attachment_media_type(content),
        session,
    )
    return serialize_attachment(attachment)


@router.get(
    "/{trip_id}/tickets/{ticket_id}/attachments/{attachment_id}",
    summary="Download or stream an authenticated ticket attachment",
)
async def download_ticket_attachment(
    trip_id: str,
    ticket_id: str,
    attachment_id: str,
    current_user: UserModel | None = Depends(get_optional_user),
    session: AsyncSession = Depends(get_db),
):
    file_path, filename, mime_type = await get_attachment_file(
        trip_id, ticket_id, attachment_id, current_user, session
    )

    response = FileResponse(
        path=str(file_path),
        filename=filename,
        media_type=mime_type,
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Cache-Control"] = "no-store"
    return response


@router.delete(
    "/{trip_id}/tickets/{ticket_id}/attachments/{attachment_id}",
    summary="Delete an attachment from a ticket",
)
async def delete_ticket_attachment(
    trip_id: str,
    ticket_id: str,
    attachment_id: str,
    session: Annotated[AsyncSession, Depends(get_db)],
    current_user: Annotated[UserModel | None, Depends(get_optional_user)] = None,
):
    await delete_attachment(trip_id, ticket_id, attachment_id, current_user, session)
    return {"status": "success", "message": "Attachment deleted"}
