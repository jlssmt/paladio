from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.application.trip_editing.expense_service import _compute_splits
from app.mcp.tools import expenses as expense_tools


def _expense(**overrides):
    data = {
        "id": "exp_1",
        "trip_id": "trip_1",
        "payer_id": "part_me",
        "description": "Grab airport to hotel",
        "amount": 1064.0,
        "currency": "THB",
        "category": "transport",
        "split_type": "equal",
        "splits": [],
        "expense_date": None,
        "created_at": None,
        "updated_at": None,
    }
    data.update(overrides)
    return SimpleNamespace(**data)


class _FakeResult:
    def __init__(self, participant):
        self._participant = participant

    def scalars(self):
        return self

    def first(self):
        return self._participant


class _FakeSession:
    def __init__(self, participant):
        self.participant = participant
        self.execute = AsyncMock(return_value=_FakeResult(participant))


def _user_context(session, user_id="user_1"):
    return SimpleNamespace(
        user=SimpleNamespace(id=user_id),
        session=session,
        check_access=AsyncMock(),
    )


@pytest.fixture
def participants():
    return [
        SimpleNamespace(id="part_me"),
        SimpleNamespace(id="part_friend"),
        SimpleNamespace(id="part_partner"),
    ]


@pytest.mark.asyncio
async def test_add_expense_defaults_payer_date_and_equal_split(
    monkeypatch, participants
):
    """Omitting payer/date uses the linked participant and today's default split."""
    calls = []

    async def fake_add_expense(**kwargs):
        calls.append(kwargs)
        splits = _compute_splits(
            kwargs["amount"],
            kwargs["split_type"],
            kwargs["payer_id"],
            participants,
            kwargs["splits"],
        )
        return _expense(
            payer_id=kwargs["payer_id"],
            expense_date=kwargs["expense_date"],
            splits=splits,
        )

    fake_add_expense = AsyncMock(side_effect=fake_add_expense)
    monkeypatch.setattr(expense_tools.ExpenseService, "add_expense", fake_add_expense)
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(participants[0]))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())

    result = await expense_tools.add_expense(
        trip_id="trip_1",
        amount=1064.0,
        description="Grab airport to hotel",
        currency="THB",
        category="transport",
        expense_date="2026-12-04",
    )

    assert result.ok
    assert result.data["payer_id"] == "part_me"
    assert result.data["expense_date"] == "2026-12-04"
    assert calls[0]["split_type"] == "equal"
    assert {split["participant_id"] for split in result.data["splits"]} == {
        "part_me",
        "part_friend",
        "part_partner",
    }
    assert {split["amount"] for split in result.data["splits"]} == {354.67}


@pytest.mark.asyncio
async def test_add_expense_without_linked_participant_returns_clear_error(monkeypatch):
    fake_add_expense = AsyncMock()
    monkeypatch.setattr(expense_tools.ExpenseService, "add_expense", fake_add_expense)
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(None))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())

    result = await expense_tools.add_expense(
        trip_id="trip_1",
        amount=1064.0,
        description="Grab airport to hotel",
        currency="THB",
    )

    assert not result.ok
    assert "which traveler paid" in result.error
    fake_add_expense.assert_not_awaited()


@pytest.mark.asyncio
async def test_add_expense_explicit_payer_wins_without_lookup(monkeypatch):
    fake_session = _FakeSession(None)
    fake_session.execute = AsyncMock(side_effect=AssertionError("payer lookup used"))
    fake_add_expense = AsyncMock(
        return_value=_expense(payer_id="part_other", expense_date="2026-12-04")
    )
    monkeypatch.setattr(expense_tools.ExpenseService, "add_expense", fake_add_expense)
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(fake_session)),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())

    result = await expense_tools.add_expense(
        trip_id="trip_1",
        amount=1064.0,
        description="Grab airport to hotel",
        payer_id="part_other",
        currency="THB",
    )

    assert result.ok
    assert fake_add_expense.await_args.kwargs["payer_id"] == "part_other"
    fake_session.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_update_expense_forwards_split_overrides(monkeypatch):
    fake_update = AsyncMock(return_value=_expense(split_type="custom"))
    monkeypatch.setattr(expense_tools.ExpenseService, "update_expense", fake_update)
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(None))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())

    splits = [{"participant_id": "part_me", "amount": 1064.0}]
    await expense_tools.update_expense(
        trip_id="trip_1",
        expense_id="exp_1",
        split_type="custom",
        splits=splits,
    )
    assert fake_update.await_args.kwargs["split_type"] == "custom"
    assert fake_update.await_args.kwargs["splits"] == splits

    await expense_tools.update_expense(
        trip_id="trip_1",
        expense_id="exp_1",
        excluded_participant_ids=["part_friend"],
    )
    assert fake_update.await_args.kwargs["excluded_participant_ids"] == ["part_friend"]


@pytest.mark.asyncio
async def test_update_expense_sets_and_validates_expense_date(monkeypatch):
    fake_update = AsyncMock(return_value=_expense(expense_date="2026-12-04"))
    monkeypatch.setattr(expense_tools.ExpenseService, "update_expense", fake_update)
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(None))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())

    result = await expense_tools.update_expense(
        trip_id="trip_1", expense_id="exp_1", expense_date="2026-12-04"
    )

    assert result.ok
    assert result.data["expense_date"] == "2026-12-04"
    assert fake_update.await_args.kwargs["expense_date"] == "2026-12-04"

    invalid = await expense_tools.update_expense(
        trip_id="trip_1", expense_id="exp_1", expense_date="04.12.2026"
    )

    assert not invalid.ok
    assert "YYYY-MM-DD" in invalid.error
