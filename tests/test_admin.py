"""Admin stats: hidden from everyone except ADMIN_EMAILS, aggregate-only."""

from __future__ import annotations

from datetime import date

from tests.conftest import seed_food


def _register(client, email):
    resp = client.post("/api/auth/register", json={"email": email, "password": "password123"})
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def test_stats_hidden_from_guests_and_regular_users(client, auth_headers, monkeypatch):
    monkeypatch.setenv("ADMIN_EMAILS", "boss@example.com")
    assert client.get("/api/admin/stats").status_code == 404
    assert client.get("/api/admin/stats", headers=auth_headers).status_code == 404
    bad = {"Authorization": "Bearer not-a-token"}
    assert client.get("/api/admin/stats", headers=bad).status_code == 404


def test_stats_hidden_when_no_admins_configured(client, auth_headers, monkeypatch):
    monkeypatch.delenv("ADMIN_EMAILS", raising=False)
    assert client.get("/api/admin/stats", headers=auth_headers).status_code == 404


def test_admin_route_not_in_public_docs(client):
    paths = client.get("/openapi.json").json()["paths"]
    assert not any(path.startswith("/api/admin") for path in paths)


def test_admin_sees_aggregate_counts(client, db, auth_headers, monkeypatch):
    monkeypatch.setenv("ADMIN_EMAILS", " Boss@Example.com , other@example.com")
    admin = _register(client, "boss@example.com")
    food_id = seed_food(db)
    today = date.today().isoformat()
    resp = client.post(
        "/api/tracker/logs",
        json={"food_item_id": food_id, "servings": 1, "meal_type": "Lunch", "logged_date": today},
        headers=auth_headers,
    )
    assert resp.status_code in (200, 201), resp.text

    resp = client.get("/api/admin/stats", headers=admin)
    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["users"]["total"] == 2
    assert data["users"]["new_7d"] == 2
    assert data["users"]["active_7d"] == 2
    assert sum(d["count"] for d in data["users"]["signups_by_day"]) == 2
    assert len(data["users"]["signups_by_day"]) == 30
    assert data["tracker"]["logs_total"] == 1
    assert data["tracker"]["users_logging"] == 1
    assert "terp@example.com" not in resp.text


def test_authenticated_requests_record_last_seen(client, db, auth_headers):
    db.execute("UPDATE users SET last_seen_at = NULL")
    db.commit()
    assert client.get("/api/auth/me", headers=auth_headers).status_code == 200
    row = db.execute("SELECT last_seen_at FROM users WHERE email = ?", ("terp@example.com",)).fetchone()
    assert row["last_seen_at"] is not None
