import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { apiGet } from '../api';
import { useAuth } from '../context/AuthContext';

// Owner-only stats. The server answers 404 to anyone not in ADMIN_EMAILS, and
// this page then behaves exactly like an unknown URL (redirects to /menu).

function formatDateTime(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function Card({ title, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-umd-gray bg-white dark:bg-[#1c1c1c] p-4 ${className}`}>
      <h2 className="text-xs font-bold uppercase tracking-wide text-umd-body mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="rounded-xl border border-umd-gray bg-white dark:bg-[#1c1c1c] p-4">
      <p className="text-xs font-semibold text-umd-body">{label}</p>
      <p className="mt-1 text-2xl font-extrabold text-umd-black tabular-nums">{value ?? '-'}</p>
      {sub && <p className="mt-0.5 text-xs text-umd-body">{sub}</p>}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-sm border-b border-umd-gray/60 last:border-0">
      <span className="text-umd-body">{label}</span>
      <span className="font-semibold text-umd-black tabular-nums text-right">{value}</span>
    </div>
  );
}

function SignupChart({ days }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((sum, d) => sum + d.count, 0);
  return (
    <Card title={`Signups, last ${days.length} days (${total})`} className="md:col-span-2">
      <div className="flex items-end gap-[3px] h-32" role="img" aria-label={`${total} signups in the last ${days.length} days`}>
        {days.map((d) => (
          <div key={d.date} className="group relative flex-1 h-full flex items-end">
            <div
              className={`w-full rounded-t-sm ${d.count ? 'bg-umd-red' : 'bg-umd-gray/50'}`}
              style={{ height: d.count ? `${(d.count / max) * 100}%` : '2px' }}
            />
            <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 hidden group-hover:block whitespace-nowrap rounded bg-umd-black px-1.5 py-0.5 text-[10px] text-white dark:bg-white dark:text-black">
              {d.date.slice(5)}: {d.count}
            </span>
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-umd-body">
        <span>{days[0]?.date.slice(5)}</span>
        <span>{days[days.length - 1]?.date.slice(5)}</span>
      </div>
    </Card>
  );
}

function TopList({ title, items, render, empty }) {
  return (
    <Card title={title}>
      {items.length === 0 ? (
        <p className="text-sm text-umd-body">{empty}</p>
      ) : (
        <ol className="space-y-0">
          {items.map((item, i) => (
            <Row key={item.name} label={`${i + 1}. ${item.name}`} value={render(item)} />
          ))}
        </ol>
      )}
    </Card>
  );
}

export default function AdminPage() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (signal) => {
    setRefreshing(true);
    try {
      setStats(await apiGet('/api/admin/stats', { signal }));
      setError('');
    } catch (err) {
      if (signal?.aborted) return;
      if (err.status === 404 || err.status === 401) setDenied(true);
      else setError(err.message);
    } finally {
      if (!signal?.aborted) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [user, load]);

  if (denied || !user) return <Navigate to="/menu" replace />;
  if (!stats) {
    return error
      ? <p role="alert" className="p-8 text-center text-umd-body">{error}</p>
      : <p role="status" className="p-8 text-center text-umd-body">Loading…</p>;
  }

  const { users, tracker, recipes, reviews, favorites, halls, menus } = stats;
  const maxHall = Math.max(1, ...halls.map((h) => h.logs));

  return (
    <div className="umd-container max-w-5xl px-4 py-6 pt-[calc(env(safe-area-inset-top)+1.5rem)] space-y-4">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-umd-black">TerpDining stats</h1>
          <p className="text-xs text-umd-body">Updated {formatDateTime(stats.generated_at)}</p>
        </div>
        <button
          type="button"
          onClick={() => load()}
          disabled={refreshing}
          className="min-h-9 px-3 rounded-lg text-sm font-semibold bg-umd-red text-white disabled:opacity-60"
        >
          {refreshing ? 'Refreshing…' : 'Refresh'}
        </button>
      </header>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Stat label="Total users" value={users.total} sub={`+${users.new_7d} this week, +${users.new_30d} this month`} />
        <Stat label="Active today" value={users.active_1d} sub="last 24 hours" />
        <Stat label="Active this week" value={users.active_7d} sub="last 7 days" />
        <Stat label="Active this month" value={users.active_30d} sub="last 30 days" />
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        <SignupChart days={users.signups_by_day} />
        <Card title="Menus">
          <Row label="Last scraped" value={formatDateTime(menus.last_scraped_at)} />
          <Row label="Latest menu date" value={menus.latest_menu_date || 'None'} />
          <Row label="Upcoming days loaded" value={menus.upcoming_days} />
          <Row label="Food items" value={menus.food_items.toLocaleString()} />
        </Card>
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        <Card title="Tracker">
          <Row label="Foods logged" value={tracker.logs_total.toLocaleString()} />
          <Row label="Logged this week" value={tracker.logs_7d.toLocaleString()} />
          <Row label="Users who log" value={tracker.users_logging} />
          <Row label="Users with goals" value={users.with_goals} />
        </Card>
        <Card title="Recipes">
          <Row label="Generations used" value={recipes.generations_total} />
          <Row label="Users at limit" value={recipes.users_at_limit} />
          <Row label="Sessions" value={recipes.sessions_total} />
          <Row label="Sessions this week" value={recipes.sessions_7d} />
        </Card>
        <Card title="Reviews and favorites">
          <Row label="Reviews" value={reviews.total} />
          <Row label="Reviews this week" value={reviews.new_7d} />
          <Row label="Average rating" value={reviews.average_rating ?? '-'} />
          <Row label="Favorites saved" value={favorites.total} />
        </Card>
      </div>

      <div className="grid md:grid-cols-3 gap-3">
        <Card title="Logs by dining hall">
          {halls.length === 0 ? (
            <p className="text-sm text-umd-body">No logs yet.</p>
          ) : (
            <div className="space-y-2">
              {halls.map((h) => (
                <div key={h.name}>
                  <div className="flex justify-between text-sm">
                    <span className="text-umd-body">{h.name}</span>
                    <span className="font-semibold text-umd-black tabular-nums">{h.logs}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-umd-gray/50">
                    <div className="h-full rounded-full bg-umd-red" style={{ width: `${(h.logs / maxHall) * 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
        <TopList
          title="Most reviewed"
          items={reviews.top_dishes}
          render={(d) => `${d.count} (${d.average_rating})`}
          empty="No reviews yet."
        />
        <TopList title="Most favorited" items={favorites.top_dishes} render={(d) => d.count} empty="No favorites yet." />
      </div>
    </div>
  );
}
