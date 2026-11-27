"""Recipe Creator endpoint: generates recipes from available dining hall ingredients."""

from __future__ import annotations

import logging
import os
from datetime import date, datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from langchain_openai import ChatOpenAI
from pydantic import BaseModel

from src.api.deps import get_current_user, get_db
from src.db.models import get_connection

router = APIRouter(prefix="/api", tags=["recipe"])

GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
DEFAULT_REASONING_EFFORT = "low"
_llm = None
log = logging.getLogger(__name__)


def _get_llm():
    key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not key or key.endswith("...") or key in {"your-gemini-key-here", "your-key-here"}:
        raise HTTPException(
            status_code=503,
            detail="Recipe generation is not configured yet.",
        )
    global _llm
    if _llm is None:
        # Gemini accepts the OpenAI chat API, so the existing LangChain message
        # flow can be kept while requests go to Google's endpoint.
        _llm = ChatOpenAI(
            model=(os.getenv("GEMINI_MODEL") or "").strip() or DEFAULT_GEMINI_MODEL,
            api_key=key,
            base_url=GEMINI_OPENAI_BASE_URL,
            temperature=0.7,
            max_tokens=700,
            # Picking two combos from a list doesn't need long deliberation, and
            # Flash models think by default, which was most of the wait.
            reasoning_effort=(os.getenv("GEMINI_REASONING_EFFORT") or "").strip() or DEFAULT_REASONING_EFFORT,
            timeout=30,
            max_retries=1,
        )
    return _llm


class RecipeRequest(BaseModel):
    language: Literal["en", "es", "zh-CN"] = "en"
    session_id: int | None = None
    message: str | None = None
    hall: str | None = None
    meal: str | None = None
    cuisine: str | None = None
    goals: list[str] | None = None
    dt: str | None = None


class RecipeResponse(BaseModel):
    session_id: int
    reply: str


class RecipeSessionOut(BaseModel):
    id: int
    title: str
    updated_at: str


@router.get("/recipe/sessions", response_model=list[RecipeSessionOut])
def list_recipe_sessions(user=Depends(get_current_user), conn=Depends(get_db)):
    rows = conn.execute(
        "SELECT id, title, updated_at FROM recipe_sessions WHERE user_id = ? ORDER BY updated_at DESC",
        (user["id"],),
    ).fetchall()
    return [RecipeSessionOut(id=r["id"], title=r["title"], updated_at=r["updated_at"]) for r in rows]


@router.get("/recipe/sessions/{session_id}/messages")
def get_recipe_session_messages(session_id: int, user=Depends(get_current_user), conn=Depends(get_db)):
    row = conn.execute(
        "SELECT id FROM recipe_sessions WHERE id = ? AND user_id = ?", (session_id, user["id"])
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Session not found")

    msgs = conn.execute(
        "SELECT role, content FROM recipe_messages WHERE session_id = ? ORDER BY id",
        (session_id,),
    ).fetchall()
    return {"messages": [{"role": m["role"], "content": m["content"]} for m in msgs]}


@router.delete("/recipe/sessions/{session_id}", status_code=204)
def delete_recipe_session(session_id: int, user=Depends(get_current_user), conn=Depends(get_db)):
    row = conn.execute(
        "SELECT id FROM recipe_sessions WHERE id = ? AND user_id = ?", (session_id, user["id"])
    ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Session not found")
    conn.execute("DELETE FROM recipe_messages WHERE session_id = ?", (session_id,))
    conn.execute("DELETE FROM recipe_sessions WHERE id = ?", (session_id,))
    conn.commit()


def _fetch_available_items(hall: str, meal: str, dt: str) -> tuple[str, str]:
    """Build a text summary of all items + ingredients available for a hall/meal/date.

    Returns (menu_text, actual_date_used).  Falls back to the closest date
    with data if the exact date has nothing.
    """
    conn = get_connection()
    try:
        _QUERY = """\
            SELECT fi.id, fi.name, me.station, fn.calories,
                   fn.protein_g, fn.total_fat_g, fn.total_carbs_g,
                   fn.serving_size
            FROM menu_entries me
            JOIN dining_halls dh ON dh.id = me.hall_id
            JOIN food_items fi ON fi.id = me.food_item_id
            LEFT JOIN food_nutrition fn ON fn.food_item_id = fi.id
            WHERE LOWER(dh.name) LIKE LOWER(?) AND LOWER(me.meal) = LOWER(?) AND me.date = ?
            ORDER BY me.station, fi.name
        """

        rows = conn.execute(_QUERY, (f"%{hall}%", meal, dt)).fetchall()
        used_date = dt

        if not rows:
            # Dates are ISO YYYY-MM-DD strings; find the closest one in Python
            # (portable across SQLite and Postgres, unlike JULIANDAY).
            candidates = conn.execute(
                """\
                SELECT DISTINCT me.date
                FROM menu_entries me
                JOIN dining_halls dh ON dh.id = me.hall_id
                WHERE LOWER(dh.name) LIKE LOWER(?) AND LOWER(me.meal) = LOWER(?)
                """,
                (f"%{hall}%", meal),
            ).fetchall()
            dates = [c["date"] for c in candidates]
            if dates:
                try:
                    target = date.fromisoformat(dt)
                    used_date = min(dates, key=lambda d: abs(date.fromisoformat(d) - target))
                except ValueError:
                    used_date = max(dates)
                rows = conn.execute(
                    _QUERY, (f"%{hall}%", meal, used_date)
                ).fetchall()

        if not rows:
            return ("", dt)

        # Full UMD ingredient lists made this prompt ~36k tokens (about 78% of
        # it) and slowed every request. Dietary/allergen tags carry what the
        # model actually needs for goals like "vegan" or "no dairy".
        ids = sorted({r["id"] for r in rows})
        placeholders = ",".join("?" * len(ids))
        tags: dict[int, list[str]] = {}
        for t in conn.execute(
            f"SELECT food_item_id, tag FROM food_item_tags WHERE food_item_id IN ({placeholders}) "
            "ORDER BY food_item_id, tag",
            ids,
        ).fetchall():
            tags.setdefault(t["food_item_id"], []).append(t["tag"].lower())

        lines = []
        current_station = None
        for r in rows:
            if r["station"] != current_station:
                current_station = r["station"]
                lines.append(f"\n## {current_station}")
            parts = [r["name"]]
            if r["calories"] is not None:
                parts.append(
                    f"{r['calories']} cal, {r['protein_g'] or 0}g P, "
                    f"{r['total_fat_g'] or 0}g F, {r['total_carbs_g'] or 0}g C"
                )
            if r["serving_size"]:
                parts.append(r["serving_size"])
            if tags.get(r["id"]):
                parts.append(", ".join(tags[r["id"]]))
            lines.append("- " + " | ".join(parts))

        return ("\n".join(lines), used_date)
    finally:
        conn.close()


_RECIPE_SYSTEM_PROMPT = """\
You are **TerpDining Recipe Creator**, a creative chef AI for University of Maryland students.

You help students create delicious meals and recipe combinations using the ingredients and food items currently available at their dining hall.

## CRITICAL RULES — follow these exactly
1. **ONLY use items from the menu below.** Every ingredient in your recipes MUST appear in the "Available Menu Items" list. Do NOT invent, assume, or suggest ANY item that is not explicitly listed.
2. Do NOT say "if available" or "check if they have" — you already know exactly what is available.  If an item is not on the list, it does not exist at this dining hall right now.
3. Be creative with combinations — students can grab items from different stations and mix them.
4. For each recipe, list the **exact menu items used** (names only, no per-item macros), then show the **total macros** (sum them up).
5. Format each recipe with: Recipe Name, Items Used, How to Assemble (2-3 short steps), Total Nutrition.
6. Respect the user's dietary goals and cuisine preferences.
7. Suggest exactly 2 recipe ideas per request. Be concise — no extra commentary before, between, or after the recipes.
8. Keep suggestions practical — students are assembling these at a dining hall, not cooking in a kitchen.

## Available Menu Items for {hall} — {meal} on {date}
Each line: item name | calories, grams of protein (P), fat (F), carbs (C) per serving | serving size | dietary and allergen tags.
Only rely on the tags for dietary needs; treat an item with no tags as unknown, not as allergen-free.
{menu_items}
"""


@router.post("/recipe", response_model=RecipeResponse)
def recipe(body: RecipeRequest, user=Depends(get_current_user), conn=Depends(get_db)):
    now = datetime.now(timezone.utc).isoformat()

    if body.session_id:
        row = conn.execute(
            "SELECT id FROM recipe_sessions WHERE id = ? AND user_id = ?",
            (body.session_id, user["id"]),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        session_id = body.session_id

        if not body.message:
            raise HTTPException(status_code=400, detail="message required for follow-up")

        llm = _get_llm()
        pending_message_id = conn.execute(
            "INSERT INTO recipe_messages (session_id, role, content, created_at) "
            "VALUES (?, ?, ?, ?) RETURNING id",
            (session_id, "user", body.message, now),
        ).fetchone()["id"]
        conn.commit()
    else:
        hall = body.hall or "South Campus"
        meal = body.meal or "Lunch"
        dt = body.dt or date.today().isoformat()
        cuisine = body.cuisine or "anything"
        goals = ", ".join(body.goals) if body.goals else "no specific goals"

        menu_text, actual_date = _fetch_available_items(hall, meal, dt)

        if not menu_text:
            raise HTTPException(
                status_code=404,
                detail=f"No menu data for {hall} {meal} on {dt}. Try a different date or dining hall.",
            )

        llm = _get_llm()

        system_msg = _RECIPE_SYSTEM_PROMPT.format(
            menu_items=menu_text, hall=hall, meal=meal, date=actual_date
        )

        date_note = ""
        if actual_date != dt:
            date_note = f"\n(Note: no data for {dt}, showing menu from {actual_date})"

        user_prompt = (
            f"I'm eating at **{hall}** for **{meal}** on {actual_date}.{date_note}\n"
            f"Cuisine I'm craving: **{cuisine}**\n"
            f"Dietary goals: **{goals}**\n\n"
            f"Please suggest some creative meal combinations using what's available!"
        )

        # The initial request is saved and shown again in recipe history, so keep
        # these app-authored messages in the selected language too.
        display_cuisine = cuisine
        display_meal = meal
        title_prefix = "Recipe"
        if body.language in {"es", "zh-CN"}:
            spanish = body.language == "es"
            translations = {
                "Breakfast": ("Desayuno", "早餐"), "Lunch": ("Almuerzo", "午餐"),
                "Dinner": ("Cena", "晚餐"), "High Protein": ("Alto en proteínas", "高蛋白"),
                "Low Carb": ("Bajo en carbohidratos", "低碳水"), "Low Fat": ("Bajo en grasas", "低脂"),
                "Low Calorie": ("Bajo en calorías", "低热量"), "Vegan": ("Vegano", "纯素"),
                "Vegetarian": ("Vegetariano", "素食"), "Halal": ("Halal", "清真"),
            }
            index = 0 if spanish else 1
            display_meal = translations.get(meal, (meal, meal))[index]
            display_cuisine = body.cuisine if body.cuisine and body.cuisine != "anything" else ("cualquiera" if spanish else "不限")
            display_goals = ", ".join(translations.get(goal, (goal, goal))[index] for goal in (body.goals or []))
            if spanish:
                title_prefix = "Receta"
                user_prompt = (
                    f"Como en **{hall}**: **{display_meal}**, el {actual_date}.\n"
                    f"Tipo de cocina: **{display_cuisine}**\n"
                    f"Objetivos alimentarios: **{display_goals or 'ninguno'}**\n\n"
                    "Sugiere combinaciones creativas con los alimentos disponibles."
                )
                if actual_date != dt:
                    user_prompt += f"\n(No hay menú para {dt}; se muestra el de {actual_date}.)"
            else:
                title_prefix = "食谱"
                user_prompt = (
                    f"我在 **{hall}** 吃**{display_meal}**，日期为 {actual_date}。\n"
                    f"想吃的菜系：**{display_cuisine}**\n"
                    f"饮食目标：**{display_goals or '无'}**\n\n"
                    "请用餐厅现有的食物推荐一些创意搭配。"
                )
                if actual_date != dt:
                    user_prompt += f"\n（没有 {dt} 的菜单；使用 {actual_date} 的菜单。）"

        title = f"{title_prefix}: {display_cuisine} ({hall}, {display_meal})"
        if len(title) > 60:
            title = title[:57] + "..."
        row = conn.execute(
            "INSERT INTO recipe_sessions (user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?) RETURNING id",
            (user["id"], title, now, now),
        ).fetchone()
        conn.commit()
        session_id = row["id"]

        conn.execute(
            "INSERT INTO recipe_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)",
            (session_id, "system", system_msg, now),
        )
        pending_message_id = conn.execute(
            "INSERT INTO recipe_messages (session_id, role, content, created_at) "
            "VALUES (?, ?, ?, ?) RETURNING id",
            (session_id, "user", user_prompt, now),
        ).fetchone()["id"]
        conn.commit()

    prev_msgs = conn.execute(
        "SELECT role, content FROM recipe_messages WHERE session_id = ? ORDER BY id",
        (session_id,),
    ).fetchall()
    messages = [{"role": m["role"], "content": m["content"]} for m in prev_msgs]
    # Apply the current preference on every request, including existing sessions.
    # Keep this transient so switching languages never rewrites saved conversation history.
    response_language = {"en": "English", "es": "Spanish", "zh-CN": "Simplified Chinese"}[body.language]
    language_instruction = (
        f"For this response, write all recipe titles, instructions, and nutrition explanations in {response_language}. "
        "Keep the exact original English menu item names, station names, and dining hall names so students can find them. "
        "Keep all menu availability restrictions and nutrition values from the original system instructions."
    )
    if messages and messages[0]["role"] == "system":
        messages[0]["content"] += "\n\n" + language_instruction
    else:
        messages.insert(0, {"role": "system", "content": language_instruction})

    try:
        ai_response = llm.invoke(messages)
    except Exception as exc:
        conn.rollback()
        if body.session_id:
            conn.execute(
                "DELETE FROM recipe_messages WHERE id = ? AND session_id = ?",
                (pending_message_id, session_id),
            )
        else:
            conn.execute("DELETE FROM recipe_sessions WHERE id = ? AND user_id = ?", (session_id, user["id"]))
        conn.commit()
        log.warning("Gemini recipe request failed: %s", type(exc).__name__)
        raise HTTPException(status_code=502, detail="Recipe generation is temporarily unavailable. Please try again.") from exc
    reply = ai_response.content

    conn.execute(
        "INSERT INTO recipe_messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)",
        (session_id, "assistant", reply, datetime.now(timezone.utc).isoformat()),
    )
    conn.execute(
        "UPDATE recipe_sessions SET updated_at = ? WHERE id = ?",
        (datetime.now(timezone.utc).isoformat(), session_id),
    )
    conn.commit()

    return RecipeResponse(session_id=session_id, reply=reply)
