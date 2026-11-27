"""Recipe generation has no consent gate or per-account request cap: Gemini's free tier is free to use."""


def test_gemini_requires_an_api_key_before_using_a_recipe_request(
    client, auth_headers, db, monkeypatch
):
    monkeypatch.delenv('GEMINI_API_KEY', raising=False)
    monkeypatch.setenv('OPENAI_API_KEY', 'old-key-does-not-enable-gemini')
    response = client.post('/api/recipe', headers=auth_headers, json={
        'session_id': 1, 'message': 'Make me a recipe',
    })
    # An invalid session is rejected before provider configuration is checked.
    assert response.status_code == 404

    user_id = db.execute("SELECT id FROM users WHERE email = ?", ('terp@example.com',)).fetchone()['id']
    now = '2026-10-09T12:00:00+00:00'
    session_id = db.execute(
        "INSERT INTO recipe_sessions (user_id, title, created_at, updated_at) "
        "VALUES (?, ?, ?, ?) RETURNING id",
        (user_id, 'Test recipe', now, now),
    ).fetchone()['id']
    db.commit()
    response = client.post('/api/recipe', headers=auth_headers, json={
        'session_id': session_id, 'message': 'Make me a recipe',
    })
    assert response.status_code == 503
    assert 'not configured' in response.json()['detail']
    assert db.execute('SELECT COUNT(*) AS n FROM recipe_messages').fetchone()['n'] == 0

    visible_error = client.post('/api/recipe', headers={
        **auth_headers, 'Origin': 'http://localhost:5173',
    }, json={
        'session_id': session_id, 'message': 'Make me a recipe',
    })
    assert visible_error.status_code == 503
    assert visible_error.headers['access-control-allow-origin'] == 'http://localhost:5173'


def test_gemini_client_uses_google_endpoint_and_key(monkeypatch):
    from src.api import recipe

    calls = []

    def fake_chat_openai(**kwargs):
        calls.append(kwargs)
        return object()

    monkeypatch.setenv('GEMINI_API_KEY', 'test-only-gemini-key')
    monkeypatch.setenv('GEMINI_MODEL', 'gemini-3.8-flash')
    monkeypatch.setattr(recipe, '_llm', None)
    monkeypatch.setattr(recipe, 'ChatOpenAI', fake_chat_openai)
    client = recipe._get_llm()
    assert client is recipe._get_llm()
    assert len(calls) == 1
    assert calls[0]['api_key'] == 'test-only-gemini-key'
    assert calls[0]['base_url'] == recipe.GEMINI_OPENAI_BASE_URL
    assert calls[0]['model'] == 'gemini-3.8-flash'
    assert calls[0]['reasoning_effort'] == 'low'


def test_menu_prompt_uses_tags_not_ingredient_lists(db):
    from src.api.recipe import _fetch_available_items
    from tests.conftest import seed_food

    food_id = seed_food(db, name='Tofu Stir Fry', calories=210, protein=12.0, fat=8.0, carbs=20.0)
    db.execute(
        "UPDATE food_nutrition SET ingredients = ?, serving_size = ? WHERE food_item_id = ?",
        ('Tofu (soybeans, water, calcium sulfate), soy sauce (wheat)', '4 oz', food_id),
    )
    hall_id = db.execute("SELECT id FROM dining_halls ORDER BY id LIMIT 1").fetchone()['id']
    hall_name = db.execute("SELECT name FROM dining_halls WHERE id = ?", (hall_id,)).fetchone()['name']
    db.execute(
        "INSERT INTO menu_entries (hall_id, date, meal, station, food_item_id, scraped_at) VALUES (?, ?, ?, ?, ?, ?)",
        (hall_id, '2026-11-26', 'Lunch', 'Wok', food_id, '2026-11-26T00:00:00+00:00'),
    )
    for tag in ('vegan', 'Contains soy'):
        db.execute("INSERT INTO food_item_tags (food_item_id, tag) VALUES (?, ?)", (food_id, tag))
    db.commit()

    text, used = _fetch_available_items(hall_name, 'Lunch', '2026-11-26')
    assert used == '2026-11-26'
    assert '## Wok' in text
    assert '- Tofu Stir Fry | 210 cal, 12.0g P, 8.0g F, 20.0g C | 4 oz | contains soy, vegan' in text
    assert 'calcium sulfate' not in text


def test_failed_follow_up_removes_unsent_message(
    client, auth_headers, db, monkeypatch
):
    user_id = db.execute("SELECT id FROM users WHERE email = ?", ('terp@example.com',)).fetchone()['id']
    now = '2026-10-09T12:00:00+00:00'
    session_id = db.execute(
        "INSERT INTO recipe_sessions (user_id, title, created_at, updated_at) "
        "VALUES (?, ?, ?, ?) RETURNING id",
        (user_id, 'Test recipe', now, now),
    ).fetchone()['id']
    db.commit()

    class FailingLLM:
        def invoke(self, _messages):
            raise TimeoutError('simulated provider failure')

    monkeypatch.setattr('src.api.recipe._get_llm', lambda: FailingLLM())
    response = client.post('/api/recipe', headers=auth_headers, json={
        'session_id': session_id, 'message': 'Try a new recipe',
    })
    assert response.status_code == 502
    assert db.execute(
        'SELECT COUNT(*) AS n FROM recipe_messages WHERE session_id = ?',
        (session_id,),
    ).fetchone()['n'] == 0


def test_account_can_send_unlimited_recipe_requests(
    client, auth_headers, db, monkeypatch
):
    user_id = db.execute(
        "SELECT id FROM users WHERE email = ?", ('terp@example.com',)
    ).fetchone()['id']
    now = '2026-09-26T12:00:00+00:00'
    session_id = db.execute(
        "INSERT INTO recipe_sessions (user_id, title, created_at, updated_at) "
        "VALUES (?, ?, ?, ?) RETURNING id",
        (user_id, 'Test recipe', now, now),
    ).fetchone()['id']
    db.commit()

    calls = []

    class FakeLLM:
        def invoke(self, messages):
            calls.append(messages)
            return type('Response', (), {'content': 'A dining hall recipe.'})()

    monkeypatch.setattr('src.api.recipe._get_llm', lambda: FakeLLM())
    for attempt in range(1, 5):
        response = client.post('/api/recipe', headers=auth_headers, json={
            'session_id': session_id,
            'message': f'Please adjust recipe {attempt}',
        })
        assert response.status_code == 200, response.text

    assert len(calls) == 4
    assert db.execute(
        "SELECT COUNT(*) AS n FROM recipe_messages WHERE session_id = ?",
        (session_id,),
    ).fetchone()['n'] == 8


def test_recipe_languages_and_follow_up_switching(client, auth_headers, db, monkeypatch):
    from src.api import recipe

    calls = []

    class FakeLLM:
        def invoke(self, messages):
            calls.append(messages)
            return type('Response', (), {'content': 'A localized recipe.'})()

    monkeypatch.setattr(recipe, '_get_llm', lambda: FakeLLM())
    monkeypatch.setattr(recipe, '_fetch_available_items', lambda *args: ('- **Scrambled Eggs** | 100 cal', '2026-11-26'))
    for code, expected, prefix in [('en', 'English', 'Recipe:'), ('es', 'Spanish', 'Receta:'), ('zh-CN', 'Simplified Chinese', '食谱:')]:
        payload = {'hall': 'South Campus', 'meal': 'Lunch', 'dt': '2026-11-26', 'goals': ['High Protein']}
        # Omitting the language remains compatible with existing clients.
        if code != 'en':
            payload['language'] = code
        response = client.post('/api/recipe', headers=auth_headers, json=payload)
        assert response.status_code == 200, response.text
        session_id = response.json()['session_id']
        assert expected in calls[-1][0]['content']
        assert calls[-1][0]['role'] == 'system'
        assert 'Keep the exact original English menu item names' in calls[-1][0]['content']
        assert '**Scrambled Eggs** | 100 cal' in calls[-1][0]['content']
        title = db.execute('SELECT title FROM recipe_sessions WHERE id = ?', (session_id,)).fetchone()['title']
        assert title.startswith(prefix)
        next_code = 'es' if code != 'es' else 'zh-CN'
        next_language = 'Spanish' if next_code == 'es' else 'Simplified Chinese'
        follow_up = client.post('/api/recipe', headers=auth_headers, json={
            'session_id': session_id, 'message': 'Another idea', 'language': next_code,
        })
        assert follow_up.status_code == 200
        assert next_language in calls[-1][0]['content']
        # Only the original menu context is stored, not one language prompt per turn.
        count = db.execute("SELECT COUNT(*) AS n FROM recipe_messages WHERE session_id = ? AND role = 'system'", (session_id,)).fetchone()['n']
        assert count == 1


def test_recipe_rejects_unsupported_language_before_creating_session(client, auth_headers, db, monkeypatch):
    def unexpected_model_call():
        raise AssertionError('Invalid languages must not reach the provider')

    monkeypatch.setattr('src.api.recipe._get_llm', unexpected_model_call)
    response = client.post('/api/recipe', headers=auth_headers, json={'language': 'fr'})
    assert response.status_code == 422
    assert db.execute('SELECT COUNT(*) AS n FROM recipe_sessions').fetchone()['n'] == 0
