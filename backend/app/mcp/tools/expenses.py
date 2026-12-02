"""Trip expenses, budget, and settlement MCP tools."""

from datetime import date
from typing import Any
from mcp.server.fastmcp import Context
from sqlalchemy import select

from app.core.access import TripAccessLevel
from app.application.trip_editing.expense_service import ExpenseService
from app.db.models import TripParticipantModel
from app.mcp.context import get_user_context
from app.mcp.audit import log_agent_action
from app.mcp.schemas import ToolResult
from app.mcp.proposals import create_proposal
from app.engine.currency import (
    CurrencyRateError,
    fetch_live_rates,
    get_cached_rate,
    convert_currency as engine_convert_currency,
)


def _normalize_expense_date(value: str | None) -> str | None:
    """Validates an optional ISO expense date, raising ValueError when invalid."""
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    try:
        parsed = date.fromisoformat(value)
    except (TypeError, ValueError):
        parsed = None
    if parsed is None or parsed.isoformat() != value:
        raise ValueError("expense_date must be an ISO date in YYYY-MM-DD format.")
    return value


def _serialize_expense(e: Any) -> dict[str, Any]:
    if hasattr(e, "model_dump"):
        return e.model_dump()
    return {
        "id": str(getattr(e, "id", "")),
        "trip_id": str(getattr(e, "trip_id", "")),
        "payer_id": str(getattr(e, "payer_id", "")),
        "description": getattr(e, "description", ""),
        "amount": float(getattr(e, "amount", 0.0)),
        "currency": getattr(e, "currency", "EUR"),
        "category": getattr(e, "category", "other"),
        "split_type": getattr(e, "split_type", "equal"),
        "splits": getattr(e, "splits", []) or [],
        "expense_date": getattr(e, "expense_date", None),
        "created_at": (
            e.created_at.isoformat()
            if hasattr(e, "created_at") and getattr(e, "created_at", None)
            else None
        ),
        "updated_at": (
            e.updated_at.isoformat()
            if hasattr(e, "updated_at") and getattr(e, "updated_at", None)
            else None
        ),
    }


async def list_expenses(
    trip_id: str,
    ctx: Context | None = None,
) -> ToolResult:
    """Lists all recorded expenses and their participant split allocations for this trip."""
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.READ)

    expenses = await ExpenseService.list_expenses(trip_id, u_ctx.user, u_ctx.session)

    await log_agent_action(
        session=u_ctx.session,
        tool="list_expenses",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id},
    )

    total_amount = sum(e.amount for e in expenses)
    return ToolResult(
        ok=True,
        summary=f"Found {len(expenses)} expense(s) totaling {total_amount:.2f}.",
        data={
            "total_expenses": len(expenses),
            "total_amount": round(total_amount, 2),
            "expenses": [_serialize_expense(e) for e in expenses],
        },
    )


async def add_expense(
    trip_id: str,
    amount: float,
    description: str,
    payer_id: str | None = None,
    currency: str = "EUR",
    category: str = "other",
    split_type: str = "equal",  # 'equal', 'percentage', 'custom', 'exclude-participant'
    splits: list[dict[str, Any]] | None = None,
    excluded_participant_ids: list[str] | None = None,
    expense_date: str | None = None,
    ctx: Context | None = None,
) -> ToolResult:
    """
    Records a new trip expense and calculates individual participant cost shares.

    payer_id defaults to the trip participant linked to the requesting user;
    pass another participant's id when someone else paid. expense_date accepts
    an ISO date (YYYY-MM-DD) and defaults to today.
    """
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.EDIT)

    try:
        expense_date = _normalize_expense_date(expense_date)
    except ValueError as e:
        return ToolResult(ok=False, summary=str(e), error=str(e))

    payer_id = (payer_id or "").strip() or None
    if payer_id is None:
        if u_ctx.user is None:
            return ToolResult(
                ok=False,
                summary="Could not determine who paid.",
                error="Ask which traveler paid and pass their payer_id.",
            )
        result = await u_ctx.session.execute(
            select(TripParticipantModel)
            .where(
                TripParticipantModel.trip_id == trip_id,
                TripParticipantModel.user_id == u_ctx.user.id,
            )
            .limit(1)
        )
        participant = result.scalars().first()
        if participant is None:
            return ToolResult(
                ok=False,
                summary="Could not determine who paid.",
                error=(
                    "No participant is linked to your account. "
                    "Ask which traveler paid and pass their payer_id."
                ),
            )
        payer_id = participant.id

    expense = await ExpenseService.add_expense(
        trip_id=trip_id,
        payer_id=payer_id,
        amount=amount,
        description=description,
        user=u_ctx.user,
        session=u_ctx.session,
        currency=currency,
        category=category,
        split_type=split_type,
        splits=splits,
        excluded_participant_ids=excluded_participant_ids,
        expense_date=expense_date,
    )

    await log_agent_action(
        session=u_ctx.session,
        tool="add_expense",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id, "amount": amount, "description": description},
    )

    return ToolResult(
        ok=True,
        summary=f"Added expense '{description}' ({amount:.2f} {currency}) split across {len(expense.splits)} traveler(s).",
        data=_serialize_expense(expense),
    )


async def update_expense(
    trip_id: str,
    expense_id: str,
    amount: float | None = None,
    description: str | None = None,
    category: str | None = None,
    expense_date: str | None = None,
    split_type: str | None = None,
    splits: list[dict[str, Any]] | None = None,
    excluded_participant_ids: list[str] | None = None,
    ctx: Context | None = None,
) -> ToolResult:
    """
    Updates properties of an existing trip expense.

    expense_date accepts an ISO date (YYYY-MM-DD). split_type, splits, and
    excluded_participant_ids change who shares the expense.
    """
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.EDIT)

    try:
        expense_date = _normalize_expense_date(expense_date)
    except ValueError as e:
        return ToolResult(ok=False, summary=str(e), error=str(e))

    updated = await ExpenseService.update_expense(
        trip_id=trip_id,
        expense_id=expense_id,
        user=u_ctx.user,
        session=u_ctx.session,
        amount=amount,
        description=description,
        category=category,
        expense_date=expense_date,
        split_type=split_type,
        splits=splits,
        excluded_participant_ids=excluded_participant_ids,
    )

    await log_agent_action(
        session=u_ctx.session,
        tool="update_expense",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id, "expense_id": expense_id},
    )

    return ToolResult(
        ok=True,
        summary=f"Updated expense '{expense_id}' successfully.",
        data=_serialize_expense(updated),
    )


async def delete_expense(
    trip_id: str,
    expense_id: str,
    confirmed: bool = False,
    ctx: Context | None = None,
) -> ToolResult:
    """
    Deletes an expense from the trip ledger.
    Tier C: requires user confirmation.
    """
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.EDIT)

    if not confirmed:
        summary = f"Delete expense '{expense_id}'. Please confirm."
        proposal = await create_proposal(
            trip_id=trip_id,
            tool="delete_expense",
            summary=summary,
            arguments={"trip_id": trip_id, "expense_id": expense_id},
        )
        return ToolResult(
            ok=False,
            requires_confirmation=True,
            summary=summary,
            proposal=proposal,
        )

    await ExpenseService.delete_expense(
        trip_id=trip_id,
        expense_id=expense_id,
        user=u_ctx.user,
        session=u_ctx.session,
    )

    await log_agent_action(
        session=u_ctx.session,
        tool="delete_expense",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id, "expense_id": expense_id},
    )

    return ToolResult(
        ok=True,
        summary=f"Deleted expense '{expense_id}' successfully.",
    )


async def get_budget_breakdown(
    trip_id: str,
    target_currency: str = "EUR",
    ctx: Context | None = None,
) -> ToolResult:
    """
    Computes overall budget breakdown combining itinerary stop costs and recorded expenses.
    """
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.READ)

    breakdown = await ExpenseService.get_budget_breakdown(
        trip_id=trip_id,
        user=u_ctx.user,
        session=u_ctx.session,
        target_currency=target_currency,
    )

    await log_agent_action(
        session=u_ctx.session,
        tool="get_budget_breakdown",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id, "target_currency": target_currency},
    )

    total = breakdown.get("total_budget", 0.0)
    return ToolResult(
        ok=True,
        summary=f"Total trip cost: {total:.2f} {target_currency}.",
        data=breakdown,
    )


async def get_settlement(
    trip_id: str,
    simplify: bool = True,
    ctx: Context | None = None,
) -> ToolResult:
    """
    Computes net traveler balances and simplified debt settlement transfers.
    """
    u_ctx = await get_user_context(ctx)
    await u_ctx.check_access(trip_id, TripAccessLevel.READ)

    settlement = await ExpenseService.get_settlement(
        trip_id=trip_id,
        user=u_ctx.user,
        session=u_ctx.session,
        simplify=simplify,
    )

    await log_agent_action(
        session=u_ctx.session,
        tool="get_settlement",
        outcome="success",
        user_id=u_ctx.user.id if u_ctx.user else None,
        trip_id=trip_id,
        args={"trip_id": trip_id, "simplify": simplify},
    )

    transfers = settlement.get("transfers", [])
    return ToolResult(
        ok=True,
        summary=f"Calculated settlement: {len(transfers)} simplified transfer(s) required.",
        data=settlement,
    )


async def convert_currency(
    amount: float,
    from_currency: str,
    to_currency: str,
    ctx: Context | None = None,
) -> ToolResult:
    """Converts money amount between fiat currencies using live exchange rates or air-gapped snapshot."""
    from_c = from_currency.upper()
    to_c = to_currency.upper()
    rates = await fetch_live_rates(from_c)
    target_rate = rates.get(to_c)
    try:
        converted = engine_convert_currency(
            amount, from_c, to_c, custom_rate=target_rate
        )
    except CurrencyRateError as exc:
        return ToolResult(
            ok=False,
            summary=f"Could not convert {amount:.2f} {from_c} to {to_c}.",
            error=str(exc),
        )

    if from_c == to_c:
        rate = 1.0
    else:
        if target_rate is None:
            target_rate = get_cached_rate(from_c, to_c, auto_fetch=False)
        if target_rate is None:
            return ToolResult(
                ok=False,
                summary=f"Could not convert {amount:.2f} {from_c} to {to_c}.",
                error=f"No exchange rate available for {from_c} to {to_c}.",
            )
        rate = converted / amount if amount else target_rate

    return ToolResult(
        ok=True,
        summary=f"{amount:.2f} {from_c} = {converted:.2f} {to_c} (rate: {rate:.4f})",
        data={
            "amount": amount,
            "from_currency": from_c,
            "to_currency": to_c,
            "converted_amount": round(converted, 2),
            "exchange_rate": rate,
        },
    )
