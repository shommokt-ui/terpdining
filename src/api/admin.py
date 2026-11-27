"""Private usage stats for the site owner.

Only accounts listed in ``ADMIN_EMAILS`` (comma-separated) can read this.
Everyone else, signed in or not, gets the same 404 an unknown URL gets, and
the route is left out of the public OpenAPI docs, so nothing reveals that it
exists. Responses are aggregate counts only: no emails or per-user data.
"""

from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException

from src.api.deps import get_current_user_optional, get_db

router = APIRouter(prefix="/api/admin", include_in_schema=False)

SIGNUP_CHART_DAYS = 30
TOP_LIMIT = 5


def _admin_emails() -> set[str]:
    raw = os.getenv("ADMIN_EMAILS") or ""
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def require_admin(user=Depends(get_current_user_optional)) -> dict:
    if user is None or user["email"].lower() not in _admin_emails():
        raise HTTPException(status_code=404, detail="Not Found")
    return user


def _scalar(conn, sql: str, params=()) -> float:
    """Run a one-value query. The value must be aliased ``AS v`` (Postgres rows are dicts)."""
    row = conn.execute(sql, params).fetchone()
    value = row["v"] if row is not None else None
    return value or 0


def _active_users(conn, since: str) -> int:
    return int(_scalar(
        conn,
        "SELECT COUNT(*) AS v FROM ("
        " SELECT id AS user_id FROM users WHERE last_seen_at >= ?"
        " UNION SELECT user_id FROM food_logs WHERE created_at >= ?"
        " UNION SELECT user_id FROM recipe_sessions WHERE updated_at >= ?"
        " UNION SELECT user_id FROM reviews WHERE created_at >= ? AND user_id IS NOT NULL"
        ") AS active",
        (since, since, since, since),
    ))


def _signups_by_day(conn, now: datetime) -> list[dict]:
    start = (now - timedelta(days=SIGNUP_CHART_DAYS - 1)).date()
    rows = conn.execute(
        "SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM users "
        "WHERE created_at >= ? GROUP BY substr(created_at, 1, 10)",
        (start.isoformat(),),
    ).fetchall()
    counts = {row["day"]: int(row["n"]) for row in rows}
    days = [start + timedelta(days=i) for i in range(SIGNUP_CHART_DAYS)]
    return [{"date": d.isoformat(), "count": counts.get(d.isoformat(), 0)} for d in days]


@router.get("/stats")
def stats(_admin=Depends(require_admin), conn=Depends(get_db)):
    now = datetime.now(timezone.utc)
    day_ago = (now - timedelta(days=1)).isoformat()
    week_ago = (now - timedelta(days=7)).isoformat()
    month_ago = (now - timedelta(days=30)).isoformat()
    today = date.today().isoformat()

    users = {
        "total": int(_scalar(conn, "SELECT COUNT(*) AS v FROM users")),
        "new_7d": int(_scalar(conn, "SELECT COUNT(*) AS v FROM users WHERE created_at >= ?", (week_ago,))),
        "new_30d": int(_scalar(conn, "SELECT COUNT(*) AS v FROM users WHERE created_at >= ?", (month_ago,))),
        "active_1d": _active_users(conn, day_ago),
        "active_7d": _active_users(conn, week_ago),
        "active_30d": _active_users(conn, month_ago),
        "with_goals": int(_scalar(conn, "SELECT COUNT(*) AS v FROM user_goals")),
        "signups_by_day": _signups_by_day(conn, now),
    }

    tracker = {
        "logs_total": int(_scalar(conn, "SELECT COUNT(*) AS v FROM food_logs")),
        "logs_7d": int(_scalar(conn, "SELECT COUNT(*) AS v FROM food_logs WHERE created_at >= ?", (week_ago,))),
        "users_logging": int(_scalar(conn, "SELECT COUNT(DISTINCT user_id) AS v FROM food_logs")),
    }

    recipes = {
        "generations_total": int(_scalar(conn, "SELECT SUM(generations) AS v FROM user_recipe_usage")),
        "users_at_limit": int(_scalar(conn, "SELECT COUNT(*) AS v FROM user_recipe_usage WHERE generations >= 3")),
        "sessions_total": int(_scalar(conn, "SELECT COUNT(*) AS v FROM recipe_sessions")),
        "sessions_7d": int(_scalar(conn, "SELECT COUNT(*) AS v FROM recipe_sessions WHERE created_at >= ?", (week_ago,))),
    }

    avg = _scalar(conn, "SELECT AVG(rating) AS v FROM reviews")
    reviews = {
        "total": int(_scalar(conn, "SELECT COUNT(*) AS v FROM reviews")),
        "new_7d": int(_scalar(conn, "SELECT COUNT(*) AS v FROM reviews WHERE created_at >= ?", (week_ago,))),
        "average_rating": round(float(avg), 2) if avg else None,
        "top_dishes": [
            {"name": row["name"], "count": int(row["n"]), "average_rating": round(float(row["avg_rating"]), 2)}
            for row in conn.execute(
                "SELECT fi.name AS name, COUNT(*) AS n, AVG(r.rating) AS avg_rating "
                "FROM reviews r JOIN food_items fi ON fi.id = r.food_item_id "
                "GROUP BY fi.name ORDER BY n DESC, fi.name LIMIT ?",
                (TOP_LIMIT,),
            ).fetchall()
        ],
    }

    favorites = {
        "total": int(_scalar(conn, "SELECT COUNT(*) AS v FROM user_favorite_foods")),
        "top_dishes": [
            {"name": row["food_name"], "count": int(row["n"])}
            for row in conn.execute(
                "SELECT food_name, COUNT(*) AS n FROM user_favorite_foods "
                "GROUP BY food_name ORDER BY n DESC, food_name LIMIT ?",
                (TOP_LIMIT,),
            ).fetchall()
        ],
    }

    # UMD issues a separate food_item_id per hall, so a logged item maps to one hall.
    halls = [
        {"name": row["name"], "logs": int(row["n"])}
        for row in conn.execute(
            "SELECT dh.name AS name, COUNT(*) AS n FROM food_logs fl "
            "JOIN (SELECT DISTINCT food_item_id, hall_id FROM menu_entries) me "
            "  ON me.food_item_id = fl.food_item_id "
            "JOIN dining_halls dh ON dh.id = me.hall_id "
            "GROUP BY dh.name ORDER BY n DESC, dh.name"
        ).fetchall()
    ]

    menus_row = conn.execute(
        "SELECT MAX(scraped_at) AS last_scraped, MAX(date) AS latest_date FROM menu_entries"
    ).fetchone()
    menus = {
        "last_scraped_at": menus_row["last_scraped"] if menus_row else None,
        "latest_menu_date": menus_row["latest_date"] if menus_row else None,
        "upcoming_days": int(_scalar(
            conn, "SELECT COUNT(DISTINCT date) AS v FROM menu_entries WHERE date >= ?", (today,)
        )),
        "food_items": int(_scalar(conn, "SELECT COUNT(*) AS v FROM food_items")),
    }

    return {
        "generated_at": now.isoformat(),
        "users": users,
        "tracker": tracker,
        "recipes": recipes,
        "reviews": reviews,
        "favorites": favorites,
        "halls": halls,
        "menus": menus,
    }
