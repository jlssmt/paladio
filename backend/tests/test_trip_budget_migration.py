import importlib.util
from pathlib import Path

MIGRATION_PATH = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "c4d5e6f7a8b9_canonicalize_trip_budget_currency.py"
)
_SPEC = importlib.util.spec_from_file_location("trip_budget_migration", MIGRATION_PATH)
assert _SPEC and _SPEC.loader
migration = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(migration)


def test_upgrade_uses_legacy_amount_and_preserves_nested_currency():
    migrated, changed = migration._canonicalize(
        {
            "budget": 777,
            "currency": "USD",
            "travel_constraints": {
                "budget_usd": 100,
                "budget": 999,
                "currency": "EUR",
            },
        }
    )

    assert changed is True
    assert migrated == {"travel_constraints": {"budget": 100, "currency": "EUR"}}


def test_upgrade_inherits_top_level_currency_and_defaults_legacy_to_usd():
    inherited, _ = migration._canonicalize(
        {"currency": "GBP", "travel_constraints": {"budget_usd": 2000}}
    )
    legacy_usd, _ = migration._canonicalize(
        {"travel_constraints": {"budget_usd": 2000}}
    )

    assert inherited == {"travel_constraints": {"budget": 2000, "currency": "GBP"}}
    assert legacy_usd == {"travel_constraints": {"budget": 2000, "currency": "USD"}}


def test_upgrade_prefers_nested_budget_over_top_level_and_defaults_currency():
    migrated, _ = migration._canonicalize({"budget": 700, "currency": "CAD"})
    nested_wins, _ = migration._canonicalize(
        {"budget": 800, "travel_constraints": {"budget": 500}}
    )
    eur_default, _ = migration._canonicalize({"travel_constraints": {"budget": 300}})

    assert migrated == {"travel_constraints": {"budget": 700, "currency": "CAD"}}
    assert nested_wins == {"travel_constraints": {"budget": 500}}
    assert eur_default == {"travel_constraints": {"budget": 300}}


def test_upgrade_prefers_valid_legacy_budget_usd_over_nested_and_top_level():
    migrated, _ = migration._canonicalize(
        {
            "budget": 800,
            "travel_constraints": {"budget_usd": 100, "budget": 500},
        }
    )
    invalid_legacy, _ = migration._canonicalize(
        {
            "travel_constraints": {
                "budget_usd": "not-a-number",
                "budget": 500,
            }
        }
    )

    assert migrated == {"travel_constraints": {"budget": 100, "currency": "USD"}}
    assert invalid_legacy == {"travel_constraints": {"budget": 500}}


def test_downgrade_mirrors_canonical_amount_and_currency():
    legacy, changed = migration._legacyize(
        {"travel_constraints": {"budget": 100, "currency": "GBP"}}
    )
    eur_default, _ = migration._legacyize({"travel_constraints": {"budget": 300}})

    assert changed is True
    assert legacy == {
        "budget": 100,
        "currency": "GBP",
        "travel_constraints": {
            "budget": 100,
            "budget_usd": 100,
            "currency": "GBP",
        },
    }
    assert eur_default == {
        "budget": 300,
        "currency": "EUR",
        "travel_constraints": {
            "budget": 300,
            "budget_usd": 300,
            "currency": "EUR",
        },
    }
