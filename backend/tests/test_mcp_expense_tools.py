from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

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


@pytest.mark.asyncio
async def test_add_expense_against_real_service_signature(monkeypatch, participants):
    """Autospec rejects kwargs the service does not accept (regression: notes)."""
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(participants[0]))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())
    splits = [
        {"participant_id": "part_me", "percentage": 50.0},
        {"participant_id": "part_friend", "percentage": 50.0},
    ]

    with patch.object(
        expense_tools.ExpenseService,
        "add_expense",
        autospec=True,
        return_value=_expense(expense_date="2026-12-04"),
    ) as fake_add:
        result = await expense_tools.add_expense(
            trip_id="trip_1",
            amount=1064.0,
            description="Grab airport to hotel",
            currency="THB",
            category="transport",
            split_type="percentage",
            splits=splits,
            excluded_participant_ids=["part_partner"],
            expense_date="2026-12-04",
        )

    assert result.ok
    kwargs = fake_add.await_args.kwargs
    assert kwargs["payer_id"] == "part_me"
    assert kwargs["expense_date"] == "2026-12-04"
    assert kwargs["split_type"] == "percentage"
    assert kwargs["splits"] == splits
    assert kwargs["excluded_participant_ids"] == ["part_partner"]
    assert "notes" not in kwargs


@pytest.mark.asyncio
async def test_update_expense_against_real_service_signature(monkeypatch):
    """Autospec rejects kwargs the service does not accept (regression: notes)."""
    monkeypatch.setattr(
        expense_tools,
        "get_user_context",
        AsyncMock(return_value=_user_context(_FakeSession(None))),
    )
    monkeypatch.setattr(expense_tools, "log_agent_action", AsyncMock())
    splits = [{"participant_id": "part_me", "amount": 500.0}]

    with patch.object(
        expense_tools.ExpenseService,
        "update_expense",
        autospec=True,
        return_value=_expense(expense_date="2026-12-04", split_type="custom"),
    ) as fake_update:
        result = await expense_tools.update_expense(
            trip_id="trip_1",
            expense_id="exp_1",
            amount=500.0,
            description="Grab airport to hotel",
            category="transport",
            expense_date="2026-12-04",
            split_type="custom",
            splits=splits,
            excluded_participant_ids=["part_friend"],
        )

    assert result.ok
    kwargs = fake_update.await_args.kwargs
    assert kwargs["expense_date"] == "2026-12-04"
    assert kwargs["split_type"] == "custom"
    assert kwargs["splits"] == splits
    assert kwargs["excluded_participant_ids"] == ["part_friend"]
    assert "notes" not in kwargs


@pytest.mark.asyncio
async def test_convert_currency_against_real_engine_signature(monkeypatch):
    """Autospec rejects kwargs the engine does not accept (regression: rates)."""
    monkeypatch.setattr(
        expense_tools, "fetch_live_rates", AsyncMock(return_value={"THB": 0.026})
    )

    with patch.object(
        expense_tools,
        "engine_convert_currency",
        autospec=True,
        return_value=27.66,
    ) as fake_convert:
        result = await expense_tools.convert_currency(
            amount=1064.0, from_currency="EUR", to_currency="THB"
        )

    assert result.ok
    assert fake_convert.call_args.kwargs == {"custom_rate": 0.026}
    assert result.data["converted_amount"] == 27.66
    assert result.data["exchange_rate"] == pytest.approx(27.66 / 1064.0)


@pytest.mark.asyncio
async def test_convert_currency_missing_target_rate_is_not_one_to_one(monkeypatch):
    """A base-only rate table must not silently report a 1:1 conversion."""
    monkeypatch.setattr(expense_tools, "fetch_live_rates", AsyncMock(return_value={}))
    monkeypatch.setattr(expense_tools, "get_cached_rate", lambda *args, **kwargs: None)

    with patch.object(
        expense_tools,
        "engine_convert_currency",
        autospec=True,
        return_value=1064.0,
    ):
        result = await expense_tools.convert_currency(
            amount=1064.0, from_currency="EUR", to_currency="THB"
        )

    assert not result.ok
    assert "No exchange rate available" in result.error
    assert result.data is None


@pytest.mark.asyncio
async def test_convert_currency_engine_rate_error_returns_clear_failure(monkeypatch):
    from app.engine.currency import CurrencyRateError

    monkeypatch.setattr(expense_tools, "fetch_live_rates", AsyncMock(return_value={}))
    with patch.object(
        expense_tools,
        "engine_convert_currency",
        autospec=True,
        side_effect=CurrencyRateError("rate lookup failed"),
    ):
        result = await expense_tools.convert_currency(
            amount=1064.0, from_currency="EUR", to_currency="THB"
        )

    assert not result.ok
    assert result.error == "rate lookup failed"


@pytest.mark.asyncio
async def test_convert_currency_zero_amount_and_same_currency(monkeypatch):
    """The displayed rate derivation must not divide by zero or fudge same-currency."""
    monkeypatch.setattr(
        expense_tools,
        "fetch_live_rates",
        AsyncMock(return_value={"EUR": 1.0, "THB": 0.026}),
    )

    with patch.object(
        expense_tools,
        "engine_convert_currency",
        autospec=True,
        side_effect=[0.0, 100.0],
    ):
        zero = await expense_tools.convert_currency(
            amount=0.0, from_currency="EUR", to_currency="THB"
        )
        same = await expense_tools.convert_currency(
            amount=100.0, from_currency="EUR", to_currency="EUR"
        )

    assert zero.ok
    assert zero.data["exchange_rate"] == 0.026
    assert same.ok
    assert same.data["exchange_rate"] == 1.0
