"""Canonicalize saved trip budgets to travel_constraints.budget/currency.

Revision ID: c4d5e6f7a8b9
Revises: 81f6ecbd42a1

Upgrade precedence preserves the amount the published reader actually used:
1. travel_constraints.budget_usd (the legacy runtime's authoritative field)
2. travel_constraints.budget (the canonical nested field)
3. itinerary_data.budget (legacy top-level fallback)

Currency precedence is explicit nested currency, then legacy top-level currency,
then USD only when the amount came from budget_usd. Otherwise the canonical
default EUR applies. No FX conversion is performed. Top-level budget/currency
synonyms are removed after their values are normalized into travel_constraints.

Downgrade is semantic rather than byte-exact because the original shape cannot
be reconstructed without a backup table. It mirrors the canonical amount and
currency back to budget_usd and the legacy top-level fields; old readers prefer
budget_usd, so they see the same amount and currency.
"""

from __future__ import annotations

import copy
from collections.abc import Sequence
from math import isfinite
from typing import Any

from alembic import op
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

revision: str = "c4d5e6f7a8b9"
down_revision: str | Sequence[str] | None = "81f6ecbd42a1"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MISSING = object()


def _present(mapping: dict[str, Any], key: str) -> Any:
    if key not in mapping:
        return _MISSING
    value = mapping[key]
    if value is None or (isinstance(value, str) and not value.strip()):
        return _MISSING
    return value


def _valid_amount(mapping: dict[str, Any], key: str) -> Any:
    value = _present(mapping, key)
    if value is _MISSING or isinstance(value, bool):
        return _MISSING
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return _MISSING
    return value if isfinite(numeric) else _MISSING


def _currency(mapping: dict[str, Any]) -> str | None:
    value = _present(mapping, "currency")
    return value if isinstance(value, str) else None


def _canonicalize(doc: Any) -> tuple[Any, bool]:
    if not isinstance(doc, dict):
        return doc, False

    original = copy.deepcopy(doc)
    constraints = doc.get("travel_constraints")
    if not isinstance(constraints, dict):
        constraints = {}
        if "budget" not in doc and "currency" not in doc:
            return doc, False

    legacy_amount = _valid_amount(constraints, "budget_usd")
    nested_amount = _valid_amount(constraints, "budget")
    top_level_amount = _valid_amount(doc, "budget")

    if legacy_amount is not _MISSING:
        amount = legacy_amount
        amount_from_legacy_usd = True
    elif nested_amount is not _MISSING:
        amount = nested_amount
        amount_from_legacy_usd = False
    elif top_level_amount is not _MISSING:
        amount = top_level_amount
        amount_from_legacy_usd = False
    else:
        amount = _MISSING
        amount_from_legacy_usd = False

    if amount is not _MISSING and constraints.get("budget") != amount:
        constraints["budget"] = amount

    currency = _currency(constraints) or _currency(doc)
    if currency is not None:
        if constraints.get("currency") != currency:
            constraints["currency"] = currency
    elif amount_from_legacy_usd:
        constraints["currency"] = "USD"

    constraints.pop("budget_usd", None)
    doc.pop("budget", None)
    doc.pop("currency", None)
    if constraints:
        doc["travel_constraints"] = constraints

    return doc, doc != original


def _legacyize(doc: Any) -> tuple[Any, bool]:
    if not isinstance(doc, dict):
        return doc, False

    original = copy.deepcopy(doc)
    constraints = doc.get("travel_constraints")
    if not isinstance(constraints, dict):
        return doc, False

    amount = _valid_amount(constraints, "budget")
    currency = _currency(constraints) or _currency(doc)
    if amount is not _MISSING:
        constraints["budget_usd"] = amount
        doc["budget"] = amount
        if currency is None:
            currency = "EUR"
            constraints["currency"] = currency
    if currency is not None:
        doc["currency"] = currency

    return doc, doc != original


def _update_column(
    table: str,
    column: str,
    transform,
) -> None:
    connection = op.get_bind()
    rows = (
        connection.execute(text(f"SELECT id, {column} FROM {table}")).mappings().all()
    )
    statement = text(
        f"UPDATE {table} SET {column} = :payload WHERE id = :id"
    ).bindparams(bindparam("payload", type_=JSONB))
    for row in rows:
        payload, changed = transform(row[column])
        if changed:
            connection.execute(statement, {"payload": payload, "id": row["id"]})


def _update_revisions(transform) -> None:
    connection = op.get_bind()
    rows = (
        connection.execute(text("SELECT id, before, after FROM trip_revisions"))
        .mappings()
        .all()
    )
    statement = text(
        "UPDATE trip_revisions SET before = :before, after = :after WHERE id = :id"
    ).bindparams(
        bindparam("before", type_=JSONB),
        bindparam("after", type_=JSONB),
    )
    for row in rows:
        before, before_changed = transform(row["before"])
        after, after_changed = transform(row["after"])
        if before_changed or after_changed:
            connection.execute(
                statement,
                {"before": before, "after": after, "id": row["id"]},
            )


def upgrade() -> None:
    _update_column("trips", "itinerary_data", _canonicalize)
    _update_revisions(_canonicalize)


def downgrade() -> None:
    _update_column("trips", "itinerary_data", _legacyize)
    _update_revisions(_legacyize)
