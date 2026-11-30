from typing import Any

import numpy as np
from app.domain.entities.poi import ScoredPoi
from app.engine.rhythm import RhythmProfile
from app.schemas.itinerary import TravelConstraints
from app.utils.text import is_poi_mandatory

try:
    import paladio_core
except ImportError:
    paladio_core = None


def map_category_to_node_type(category: str, name: str = ""):
    """Maps string categories to paladio_core.NodeType enum."""
    category = category.upper()
    name_lower = name.lower()
    if not paladio_core:
        return None

    if "dinner" in name_lower:
        return paladio_core.NodeType.RESTAURANT_DINNER
    if "breakfast" in name_lower:
        return paladio_core.NodeType.RESTAURANT_BREAKFAST
    if "lunch" in name_lower:
        return paladio_core.NodeType.RESTAURANT_LUNCH

    mapping = {
        "HOTEL": paladio_core.NodeType.HOTEL,
        "ATTRACTION": paladio_core.NodeType.ATTRACTION,
        "MUSEUM": paladio_core.NodeType.ATTRACTION,
        "LANDMARK": paladio_core.NodeType.ATTRACTION,
        "PARK": paladio_core.NodeType.ATTRACTION,
        "BAR": paladio_core.NodeType.BAR,
        "RESTAURANT": paladio_core.NodeType.RESTAURANT_LUNCH,
        "CAFE": paladio_core.NodeType.RESTAURANT_BREAKFAST,
        "BAKERY": paladio_core.NodeType.RESTAURANT_BREAKFAST,
        "AIRPORT": paladio_core.NodeType.ATTRACTION,
        "TRANSIT": paladio_core.NodeType.ATTRACTION,
    }
    return mapping.get(category, paladio_core.NodeType.ATTRACTION)


def build_cpp_pois(
    scored_pois: list[ScoredPoi],
    day_start_mins: int,
    mandatory_names: list[str] | None = None,
    day_weekday: int = 0,
    rhythm: RhythmProfile | None = None,
) -> list[Any]:
    if not paladio_core:
        return []

    cpp_pois = []

    for sp in scored_pois:
        poi = sp.poi
        score = sp.score

        node_type = map_category_to_node_type(poi.category, poi.name)

        is_specialized_meal = any(
            s in poi.name.lower()
            for s in ("(lunch)", "(dinner)", "(breakfast)", "virtual")
        )
        open_vec = getattr(poi, "open_time_mins_by_day", None)
        close_vec = getattr(poi, "close_time_mins_by_day", None)
        daily_windows = getattr(poi, "daily_windows", None) or (
            poi.metadata.get("daily_windows")
            if hasattr(poi, "metadata") and isinstance(poi.metadata, dict)
            else None
        )
        is_closed = False
        if open_vec and len(open_vec) == 7 and 0 <= day_weekday < 7:
            o_min = open_vec[day_weekday]
            c_min = close_vec[day_weekday]
            if o_min == -1 or c_min == -1:
                is_closed = True
            elif o_min == -2 or c_min == -2:
                # UNKNOWN_TIME_SENTINEL = -2: apply category-aware soft bounds ONLY at solver mapping time
                tags = (
                    poi.metadata.get("tags", {})
                    if hasattr(poi, "metadata") and isinstance(poi.metadata, dict)
                    else {}
                )
                from app.engine.osm_signals import default_hours

                d_open, d_close = default_hours(poi.category, tags)
                o_min, c_min = d_open[day_weekday], d_close[day_weekday]
            elif (
                daily_windows
                and len(daily_windows) == 7
                and len(daily_windows[day_weekday]) >= 2
            ):
                # Multi-interval: select the window that best covers solver operating hours
                best_iv = None
                best_len = -1
                for iv_o, iv_c in daily_windows[day_weekday]:
                    iv_len = iv_c - iv_o
                    if iv_len > best_len:
                        best_len = iv_len
                        best_iv = (iv_o, iv_c)
                if best_iv:
                    o_min, c_min = best_iv
        else:
            from app.engine.osm_signals import default_hours

            d_open, d_close = default_hours(poi.category, {})
            o_min, c_min = d_open[day_weekday], d_close[day_weekday]

        if is_closed or (is_specialized_meal and (o_min == -1 or c_min == -1)):
            earliest = 1440
            latest = 0
        else:
            earliest = max(o_min, day_start_mins)
            latest = c_min

        # Guardrail 3: Midnight-crossing normalization
        if (
            latest < earliest
            and not is_closed
            and not (is_specialized_meal and (o_min == -1 or c_min == -1))
        ):
            latest += 1440

        is_mandatory = (
            is_poi_mandatory(poi.name, mandatory_names) if mandatory_names else False
        )

        is_hotel = node_type == paladio_core.NodeType.HOTEL
        node_cost = 0.0 if is_hotel else poi.cost_eur
        node_score = 0.0 if is_hotel else score
        node_dur = 0 if is_hotel else poi.duration_mins

        cat_id = getattr(poi, "category_id", 255)
        if cat_id is None:
            cat_id = 255

        cpp_poi = paladio_core.POI(
            node_type,
            node_cost,
            node_score,
            earliest,
            latest,
            node_dur,
            is_mandatory,
            cat_id,
        )

        cat = poi.category.upper()
        name = poi.name.lower()
        if (
            cat in ("RESTAURANT", "CAFE", "BAKERY")
            or "(lunch)" in name
            or "(dinner)" in name
            or "(breakfast)" in name
        ):
            is_b = False
            is_l = False
            is_d = False
            is_closed = is_specialized_meal and (o_min == -1 or c_min == -1)
            b_win = rhythm.breakfast_window if rhythm else (480, 630)
            l_win = rhythm.lunch_window if rhythm else (720, 930)
            d_win = rhythm.dinner_window if rhythm else (1170, 1410)
            if not is_closed:
                if "breakfast" in name:
                    cpp_poi.earliest_time = max(cpp_poi.earliest_time, b_win[0])
                    cpp_poi.latest_time = min(cpp_poi.latest_time, b_win[1])
                    is_b = (
                        cpp_poi.latest_time >= cpp_poi.earliest_time + cpp_poi.duration
                    )
                elif "dinner" in name:
                    cpp_poi.earliest_time = max(cpp_poi.earliest_time, d_win[0])
                    cpp_poi.latest_time = min(cpp_poi.latest_time, d_win[1])
                    is_d = (
                        cpp_poi.latest_time >= cpp_poi.earliest_time + cpp_poi.duration
                    )
                elif "lunch" in name:
                    has_b = any(
                        "breakfast" in p.poi.name.lower()
                        or "desayuno" in p.poi.name.lower()
                        for p in scored_pois
                    )
                    l_ear = max(l_win[0], 720) if has_b else l_win[0]
                    cpp_poi.earliest_time = max(cpp_poi.earliest_time, l_ear)
                    cpp_poi.latest_time = min(cpp_poi.latest_time, l_win[1])
                    is_l = (
                        cpp_poi.latest_time >= cpp_poi.earliest_time + cpp_poi.duration
                    )
                else:
                    if (
                        "cafe" in name
                        or "café" in name
                        or "bakery" in name
                        or "desayuno" in name
                        or cat in ("CAFE", "BAKERY")
                        or (earliest <= b_win[1] and latest >= b_win[0] + 30)
                    ):
                        is_b = True
                    if earliest <= l_win[1] and latest >= l_win[0] + 30:
                        is_l = True
                    if latest >= d_win[0] + 30 and earliest <= d_win[1]:
                        is_d = True
                    if not (is_b or is_l or is_d):
                        is_l = True
                        is_d = True

            cpp_poi.is_breakfast_spot = is_b
            cpp_poi.is_lunch_spot = is_l
            cpp_poi.is_dinner_spot = is_d

        cpp_pois.append(cpp_poi)

    return cpp_pois


def flatten_transit_matrix(
    transit_matrix: list[list[Any]],
) -> tuple[np.ndarray, np.ndarray]:
    n = len(transit_matrix)
    durations = np.zeros(n * n, dtype=np.int32)
    costs = np.zeros(n * n, dtype=np.float64)
    for i in range(n):
        for j in range(n):
            idx = i * n + j
            if i != j:
                cell = transit_matrix[i][j]
                if isinstance(cell, (tuple, list)):
                    durations[idx] = int(cell[0])
                    costs[idx] = float(cell[1])
                elif isinstance(cell, dict):
                    durations[idx] = int(cell.get("duration_mins", 0))
                    costs[idx] = float(cell.get("cost_eur", 0.0))
                else:
                    durations[idx] = int(getattr(cell, "duration_mins", 0))
                    costs[idx] = float(getattr(cell, "cost_eur", 0.0))
    return durations, costs


def build_optimization_config(
    constraints: TravelConstraints,
    day_start_mins: int,
    day_end_mins: int,
    start_node_index: int | None,
    end_node_index: int | None,
    exchange_rate: float = 0.92,
    cpp_pois: list[Any] | None = None,
    monotony_threshold: int = 2,
    monotony_multiplier: float = 0.5,
    max_nodes_expanded: int = 0,
    max_budget: float | None = None,
    enforce_default_meal_deadlines: bool = False,
    max_idle_time: int = 120,
    rhythm: RhythmProfile | None = None,
    requested_meals: list[str] | None = None,
) -> Any:
    if not paladio_core:
        return None

    b_window = rhythm.breakfast_window if rhythm else (480, 630)
    l_window = rhythm.lunch_window if rhythm else (720, 930)
    d_window = rhythm.dinner_window if rhythm else (1170, 1410)

    breakfast_deadline = -1
    lunch_deadline = -1
    dinner_deadline = -1

    req_meals = [
        (
            m.meal_type
            if hasattr(m, "meal_type")
            else (
                m.get("meal_type") or m.get("type") if isinstance(m, dict) else str(m)
            )
        ).lower()
        for m in (requested_meals or [])
    ]

    if not constraints.meals:
        if enforce_default_meal_deadlines:
            lunch_deadline = l_window[1]
            if "dinner" in req_meals and day_end_mins >= d_window[0] + 60:
                dinner_deadline = min(day_end_mins, d_window[1])
            if "breakfast" in req_meals and day_start_mins <= b_window[0] + 60:
                breakfast_deadline = b_window[1]
    else:
        for meal in constraints.meals:
            if hasattr(meal, "meal_type"):
                m_type = meal.meal_type.upper()
                end_mins = meal.end_time.hour * 60 + meal.end_time.minute
            elif isinstance(meal, dict):
                m_type = str(meal.get("meal_type") or meal.get("type") or "").upper()
                end_val = meal.get("end_time")
                if hasattr(end_val, "hour"):
                    end_mins = end_val.hour * 60 + end_val.minute
                elif isinstance(end_val, str) and ":" in end_val:
                    parts = end_val.split(":")[:2]
                    end_mins = int(parts[0]) * 60 + int(parts[1])
                else:
                    end_mins = -1
            else:
                m_type = str(meal).upper()
                end_mins = -1

            if "BREAKFAST" in m_type:
                breakfast_deadline = end_mins if end_mins != -1 else b_window[1]
            elif "LUNCH" in m_type:
                lunch_deadline = end_mins if end_mins != -1 else l_window[1]
            elif "DINNER" in m_type:
                if (
                    day_start_mins >= 1020
                    or "dinner" in req_meals
                    or day_end_mins >= d_window[0] + 60
                ):
                    dinner_deadline = end_mins if end_mins != -1 else d_window[1]
                else:
                    dinner_deadline = -1

    if dinner_deadline != -1 and day_end_mins >= 1260:
        inter_meal_gap = max(300, (d_window[0] - l_window[0]) + 60, 480)
        max_idle_time = max(max_idle_time, inter_meal_gap)

    if day_end_mins - day_start_mins < 240:
        breakfast_deadline = -1
        lunch_deadline = -1
        dinner_deadline = -1
    else:
        if breakfast_deadline != -1 and (
            breakfast_deadline <= day_start_mins + 90
            or breakfast_deadline > day_end_mins
        ):
            breakfast_deadline = -1
        if lunch_deadline != -1 and (
            lunch_deadline <= day_start_mins + 120 or lunch_deadline > day_end_mins
        ):
            lunch_deadline = -1
        if dinner_deadline != -1 and (
            dinner_deadline <= day_start_mins + 120 or dinner_deadline > day_end_mins
        ):
            dinner_deadline = -1

    # If cpp_pois is provided, verify candidate spots exist before enforcing meal deadlines
    if cpp_pois is not None:
        has_b = any(getattr(p, "is_breakfast_spot", False) for p in cpp_pois)
        has_l = any(getattr(p, "is_lunch_spot", False) for p in cpp_pois)
        has_d = any(getattr(p, "is_dinner_spot", False) for p in cpp_pois)
        if not has_b:
            breakfast_deadline = -1
        if not has_l:
            lunch_deadline = -1
        if not has_d:
            dinner_deadline = -1

    if max_budget is not None and max_budget > 0:
        budget_eur = max_budget
    elif constraints.budget_usd and constraints.budget_usd > 0:
        budget_eur = constraints.budget_in_eur(exchange_rate)
    else:
        budget_eur = 100000.0

    config = paladio_core.OptimizationConfig(
        max_budget=budget_eur,
        start_node_index=start_node_index,
        end_node_index=end_node_index,
        end_time_limit=day_end_mins,
        breakfast_deadline=breakfast_deadline,
        lunch_deadline=lunch_deadline,
        dinner_deadline=dinner_deadline,
        monotony_threshold=monotony_threshold,
        monotony_multiplier=monotony_multiplier,
        max_nodes_expanded=max_nodes_expanded,
        max_idle_time=max_idle_time,
    )
    return config
