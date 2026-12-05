from __future__ import annotations

import re
from math import isfinite
from typing import Any

from app.utils.opening_hours_parser import parse_time_to_minutes

_EXPLICIT_CLOCK_RE = re.compile(r"([0-9]{1,2}):([0-9]{2})")


def parse_explicit_clock_minutes(value: Any) -> int | None:
    """Strict parser for new explicit input: integer minutes or HH:MM."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        mins = value
    elif isinstance(value, float):
        if not isfinite(value) or not value.is_integer():
            return None
        mins = int(value)
    elif isinstance(value, str):
        match = _EXPLICIT_CLOCK_RE.fullmatch(value.strip())
        if not match:
            return None
        hours, minutes = map(int, match.groups())
        if hours > 23 or minutes > 59:
            return None
        mins = hours * 60 + minutes
    else:
        return None
    return mins if 0 <= mins < 1440 else None


def parse_legacy_clock_minutes(value: Any) -> int | None:
    """Lenient parser for existing stored values and anchors."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if not isfinite(float(value)):
            return None
        return int(value)
    if isinstance(value, str):
        text = value.strip().lower()
        if text not in ("sunrise", "sunset") and ":" not in text:
            return None
        try:
            return parse_time_to_minutes(":".join(text.split(":", 2)[:2]))
        except (IndexError, TypeError, ValueError):
            return None
    return None


def format_clock_minutes(mins: int) -> str:
    hours = (mins // 60) % 24
    minutes = mins % 60
    return f"{hours:02d}:{minutes:02d}"


def effective_transit_minutes(leg: Any) -> int:
    """Matches cascade's transit estimate: stored minutes or 15-minute default."""
    if isinstance(leg, dict):
        raw = leg.get("duration_minutes")
    else:
        raw = getattr(leg, "duration_minutes", None)
    if not raw:
        return 15
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return 15
    if not isfinite(value) or value < 0:
        return 15
    return int(round(value))
