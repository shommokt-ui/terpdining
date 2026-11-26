import { useLanguage } from '../context/LanguageContext';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { apiGet, apiPost, apiDelete } from '../api';
import { useAuth } from '../context/AuthContext';
import { useNavigationState } from '../context/NavigationStateContext';
import { useToast } from '../context/ToastContext';
import { MEAL_HOURS } from '../mealHours';
import { defaultMenuMeal } from '../lib/defaultMenuMeal';
import { getPreferredHall } from '../preferences';
import StarRating from '../components/StarRating';
import DishReviewsModal from '../components/DishReviewsModal';
import ExternalLink from '../components/ExternalLink';
import {
  scheduleUpcomingFavoriteNotifications,
  cancelPendingFavoriteNotifications,
  requestNotifyPermission,
  getNotifyPref,
  setNotifyPref,
  isNativeApp,
} from '../lib/favoriteNotifications';

const MEAL_ORDER = ['Breakfast', 'Brunch', 'Lunch', 'Dinner'];
const MENU_CACHE_KEY = 'terpdining-menu-cache-v1';

function readCachedMenu(date) {
  try {
    const cached = JSON.parse(localStorage.getItem(MENU_CACHE_KEY) || 'null');
    return cached?.date === date && cached.data?.halls ? cached.data : null;
  } catch {
    return null;
  }
}

function saveCachedMenu(date, data) {
  try {
    localStorage.setItem(MENU_CACHE_KEY, JSON.stringify({ date, data }));
  } catch {
    // The menu still works when browser storage is disabled or full.
  }
}

const INCLUDE_TAGS = ['vegan', 'vegetarian', 'HalalFriendly'];
const EXCLUDE_TAGS = [
  'Contains dairy', 'Contains egg', 'Contains gluten', 'Contains nuts',
  'Contains sesame', 'Contains soy', 'Contains fish', 'Contains Shellfish',
];

const ALL_BADGES = {
  'Contains dairy':     { letter: 'D',  hex: '#3978b1', label: 'Dairy' },
  'Contains egg':       { letter: 'E',  hex: '#e6ba3a', label: 'Eggs' },
  'Contains fish':      { letter: 'F',  hex: '#e33980', label: 'Fish' },
  'Contains gluten':    { letter: 'G',  hex: '#e56644', label: 'Gluten' },
  'Contains nuts':      { letter: 'N',  hex: '#df363c', label: 'Nuts' },
  'Contains sesame':    { letter: 'SS', hex: '#ea9f42', label: 'Sesame' },
  'Contains Shellfish': { letter: 'SF', hex: '#4db8ad', label: 'Shellfish' },
  'Contains soy':       { letter: 'S',  hex: '#9fcb63', label: 'Soy' },
  'HalalFriendly':      { letter: 'HF', hex: '#47b3de', label: 'Halal Friendly' },
  'vegan':              { letter: 'VG', hex: '#986aab', label: 'Vegan' },
  'vegetarian':         { letter: 'V',  hex: '#458361', label: 'Vegetarian' },
};

function localDateStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isServingNow(meal) {
  const range = MEAL_HOURS[meal];
  if (!range) return false;
  const now = new Date();
  const h = now.getHours() + now.getMinutes() / 60;
  return h >= range[0] && h < range[1];
}

function formatHour(h, locale) {
  const hour24 = Math.floor(h);
  const minutes = Math.round((h - hour24) * 60);
  const date = new Date(2000, 0, 1, hour24, minutes);
  return date.toLocaleTimeString(locale, { hour: 'numeric', ...(minutes ? { minute: '2-digit' } : {}) });
}

// Format meal hours using the selected language’s time convention.
function formatHourRange(start, end, locale) {
  return `${formatHour(start, locale)} – ${formatHour(end, locale)}`;
}

function mealTimeLabel(meal, locale) {
  const range = MEAL_HOURS[meal];
  return range ? formatHourRange(range[0], range[1], locale) : '';
}

// Derives a hall's overall open/close window from whichever meals it's serving that day.
function hallHoursLabel(mealsForHall, locale) {
  const ranges = (mealsForHall || []).map((m) => MEAL_HOURS[m]).filter(Boolean);
  if (ranges.length === 0) return null;
  const start = Math.min(...ranges.map((r) => r[0]));
  const end = Math.max(...ranges.map((r) => r[1]));
  return formatHourRange(start, end, locale);
}

function formatDisplayDate(dateStr, today, locale, t) {
  const d = new Date(`${dateStr}T12:00:00`);
  const label = d.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' });
  return dateStr === today ? t('Today, {date}', { date: label }) : label;
}

function isTooFarAhead(date, today, latestMenuDate) {
  if (!latestMenuDate || date <= latestMenuDate) return false;
  if (latestMenuDate >= today) return true;
  const latest = new Date(`${latestMenuDate}T12:00:00`);
  const todayD = new Date(`${today}T12:00:00`);
  const daysBehind = (todayD - latest) / 86400000;
  return date >= today && daysBehind <= 14;
}

function BadgeCircle({ tag, size = 'sm' }) {
  const { t } = useLanguage();
  const b = ALL_BADGES[tag];
  if (!b) return null;
  const cls = size === 'lg'
    ? 'w-6 h-6 text-[10px]'
    : 'w-5 h-5 text-[9px]';
  return (
    <span title={t(b.label)}
      className={`${cls} rounded-full text-white font-bold flex items-center justify-center shrink-0`}
      style={{ backgroundColor: b.hex }}>
      {b.letter}
    </span>
  );
}

function ItemBadges({ tags }) {
  const matching = tags.filter((t) => ALL_BADGES[t]);
  if (matching.length === 0) return null;
  return (
    <div className="flex gap-1 flex-wrap justify-end">
      {matching.map((t) => <BadgeCircle key={t} tag={t} />)}
    </div>
  );
}

// Opens the item's UMD nutrition-facts page (calories, macros, ingredients) in
// a new tab. Rendered only when the scrape captured a label URL for the item.
function NutritionLink({ url, className = '' }) {
  const { t } = useLanguage();
  if (!url) return null;
  return (
    <ExternalLink
      href={url}
      onClick={(e) => e.stopPropagation()}
      title={t("Nutrition facts & macros")}
      aria-label={t("Nutrition facts and macros")}
      className={`flex-shrink-0 -m-1.5 p-1.5 text-umd-gray-dark hover:text-umd-red transition-colors ${className}`}
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M9 7h6M9 11h6M9 15h4M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      </svg>
    </ExternalLink>
  );
}

function ItemRow({ item, hall, isFav, onToggleFav, summary, onOpenReviews }) {
  const { t } = useLanguage();
  return (
    <div className="px-4 py-1.5 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <button
          onClick={(e) => { e.stopPropagation(); onToggleFav(item.name); }}
          className="flex-shrink-0 p-0.5 transition-colors"
          title={t(isFav ? 'Remove from favorites' : 'Add to favorites')}
        >
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={isFav ? '#e21833' : 'none'} stroke={isFav ? '#e21833' : '#d1d5db'} strokeWidth={2}>
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
        </button>
        <button
          onClick={() => onOpenReviews(item, hall)}
          className="min-w-0 text-left group"
          title={t("See reviews")}
        >
          <span className="block text-sm text-umd-black truncate group-hover:text-umd-red group-hover:underline">{item.name}</span>
          {summary && summary.count > 0 && (
            <span className="flex items-center gap-1 mt-0.5">
              <StarRating value={summary.average} size="sm" />
              <span className="text-[10px] text-umd-gray-dark">{summary.average} ({summary.count})</span>
            </span>
          )}
        </button>
      </div>
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <ItemBadges tags={item.tags} />
        <NutritionLink url={item.label_url} />
      </div>
    </div>
  );
}

function StationGroup({ station, hall, items, favorites, onToggleFav, expandSignal, summaries, onOpenReviews }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(true);
  const sorted = useMemo(() => [...items].sort((a, b) => a.name.localeCompare(b.name)), [items]);

  // Render-time state adjustment (not an effect): apply the parent's expand/collapse-all
  // signal exactly once per signal change.
  const [lastSignal, setLastSignal] = useState(expandSignal);
  if (lastSignal !== expandSignal) {
    setLastSignal(expandSignal);
    if (expandSignal.version > 0) setOpen(expandSignal.open);
  }

  return (
    <div className="border border-umd-gray rounded-lg overflow-hidden bg-white dark:bg-[#1c1c1c]">
      <button onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between px-4 py-2.5 bg-umd-gray-light hover:bg-umd-gray transition-colors">
        <span className="font-semibold text-sm text-umd-black">{station}</span>
        <div className="flex items-center gap-2">
          <span className="text-xs text-umd-body">{t(items.length === 1 ? '{count} item' : '{count} items', { count: items.length })}</span>
          <svg className={`w-3.5 h-3.5 text-umd-gray-dark transition-transform ${open ? 'rotate-180' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>
      {open && (
        <div className="divide-y divide-umd-gray-light">
          {sorted.map((item, i) => (
            <ItemRow key={i} item={item} hall={hall} isFav={favorites.has(item.name)} onToggleFav={onToggleFav}
              summary={summaries?.[hall]?.[item.food_item_id]} onOpenReviews={onOpenReviews} />
          ))}
        </div>
      )}
    </div>
  );
}

function FilterBar({ includeTags, excludeTags, onToggleInclude, onToggleExclude, onClear }) {
  const { t } = useLanguage();
  const hasActive = includeTags.length > 0 || excludeTags.length > 0;

  return (
    <div className="umd-card rounded-xl px-4 py-3 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-umd-gray-dark uppercase tracking-wide">{t("Filters")}</span>
        {hasActive && <button onClick={onClear} className="text-xs text-umd-red hover:underline">{t("Clear all")}</button>}
      </div>
      <div className="space-y-1.5">
        <div className="text-[11px] text-umd-body font-medium">{t("Show only:")}</div>
        <div className="flex flex-wrap gap-1.5">
          {INCLUDE_TAGS.map((tag) => {
            const active = includeTags.includes(tag);
            const badge = ALL_BADGES[tag];
            return (
              <button key={tag} onClick={() => onToggleInclude(tag)}
                className={`text-xs px-2.5 py-1 rounded-full font-medium border transition-colors flex items-center gap-1.5 ${
                  active ? 'bg-green-50 dark:bg-green-950/30 text-green-700 dark:text-green-400 border-green-300 dark:border-green-700/60' : 'bg-white dark:bg-[#1c1c1c] text-umd-body border-umd-gray hover:border-umd-gray-dark'
                }`}>
                {badge && <span className="w-3.5 h-3.5 rounded-full text-white text-[7px] font-bold inline-flex items-center justify-center" style={{ backgroundColor: badge.hex }}>{badge.letter}</span>}
                {t(badge.label)}
              </button>
            );
          })}
        </div>
      </div>
      <div className="space-y-1.5">
        <div className="text-[11px] text-umd-body font-medium">{t("Exclude allergens:")}</div>
        <div className="flex flex-wrap gap-1.5">
          {EXCLUDE_TAGS.map((tag) => {
            const active = excludeTags.includes(tag);
            const badge = ALL_BADGES[tag];
            return (
              <button key={tag} onClick={() => onToggleExclude(tag)}
                className={`text-xs px-2.5 py-1 rounded-full font-medium border transition-colors flex items-center gap-1.5 ${
                  active ? 'bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-300 dark:border-red-800/60' : 'bg-white dark:bg-[#1c1c1c] text-umd-body border-umd-gray hover:border-umd-gray-dark'
                }`}>
                {badge && <span className="w-3.5 h-3.5 rounded-full text-white text-[7px] font-bold inline-flex items-center justify-center" style={{ backgroundColor: badge.hex }}>{badge.letter}</span>}
                {t(badge.label)}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function FavoritesAlert({ data, favorites }) {
  const { t } = useLanguage();
  const grouped = useMemo(() => {
    if (!data || favorites.size === 0) return [];
    // name -> hall -> Set of meals
    const byItem = new Map();
    for (const [hall, meals] of Object.entries(data.halls)) {
      for (const [meal, stations] of Object.entries(meals)) {
        for (const items of Object.values(stations)) {
          for (const item of items) {
            if (!favorites.has(item.name)) continue;
            if (!byItem.has(item.name)) byItem.set(item.name, new Map());
            const hallMap = byItem.get(item.name);
            if (!hallMap.has(hall)) hallMap.set(hall, new Set());
            hallMap.get(hall).add(meal);
          }
        }
      }
    }
    return [...byItem.entries()]
      .map(([name, hallMap]) => ({
        name,
        places: [...hallMap.entries()].map(([hall, mealSet]) => ({
          hall,
          meals: MEAL_ORDER.filter((m) => mealSet.has(m)),
        })),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [data, favorites]);

  if (grouped.length === 0) return null;

  return (
    <div className="rounded-xl border border-pink-200 bg-pink-50/60 dark:border-pink-900/50 dark:bg-pink-950/20 px-4 py-3 space-y-2">
      <div className="flex items-center gap-2">
        <svg className="w-4 h-4 text-red-500 flex-shrink-0" viewBox="0 0 24 24" fill="currentColor">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
        </svg>
        <span className="text-sm font-semibold text-red-800 dark:text-red-300">
          {t(grouped.length === 1 ? 'A favorite is on the menu today!' : '{count} favorites on the menu today!', { count: grouped.length })}
        </span>
      </div>
      <div className="divide-y divide-pink-200/60 dark:divide-pink-900/30">
        {grouped.map((g) => (
          <div key={g.name} className="py-1.5 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3">
            <span className="text-xs font-semibold text-umd-black sm:w-44 shrink-0 truncate">{g.name}</span>
            <div className="flex flex-wrap gap-1">
              {g.places.map((p) => (
                <span
                  key={p.hall}
                  className="inline-flex items-center gap-1 text-[11px] rounded-full bg-white/70 dark:bg-white/10 border border-pink-200 dark:border-pink-900/40 px-2 py-0.5 text-umd-body"
                >
                  <span className="font-medium text-umd-black">
                    {p.hall.replace(' Dining Hall', '')}
                  </span>
                  <span className="text-umd-gray-dark">{p.meals.map((meal) => t(meal)).join(' · ')}</span>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function MenuSkeleton({ showWakeMessage = false }) {
  const { t } = useLanguage();
  return (
    <div className="space-y-5">
      {showWakeMessage && (
        <p role="status" className="text-sm text-umd-body">
          {t("The menu server is waking up after being idle. This can take about a minute on the free plan.")}
        </p>
      )}
      <div className="flex items-center justify-between">
        <div className="skeleton h-9 w-48" />
        <div className="skeleton h-9 w-64" />
      </div>
      <div className="flex gap-2">
        <div className="skeleton h-9 w-32" />
        <div className="skeleton h-9 w-40" />
        <div className="skeleton h-9 w-24" />
      </div>
      <div className="skeleton h-11 w-full" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="border border-umd-gray rounded-lg overflow-hidden">
          <div className="skeleton h-10 w-full rounded-none" />
          <div className="p-4 space-y-3">
            <div className="skeleton h-4 w-3/4" />
            <div className="skeleton h-4 w-1/2" />
            <div className="skeleton h-4 w-2/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

function SearchBar({ value, onChange }) {
  const { t } = useLanguage();
  return (
    <div className="relative">
      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-umd-gray-dark">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M11 19a8 8 0 100-16 8 8 0 000 16z" />
        </svg>
      </span>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("Search the menu...")}
        className="w-full bg-white dark:bg-[#1c1c1c] text-umd-black border border-umd-gray rounded-lg pl-9 pr-9 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red focus:border-transparent"
      />
      {value && (
        <button
          onClick={() => onChange('')}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-umd-gray-dark hover:text-umd-red"
          aria-label={t("Clear search")}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}

function SearchResults({ data, query, includeTags, excludeTags, favorites, onToggleFav, summaries, onOpenReviews }) {
  const { t } = useLanguage();
  const q = query.trim().toLowerCase();

  // One section per dining hall; within a hall the item is identical across
  // meals/stations, so it appears once.
  const groups = useMemo(() => {
    if (!data || !q) return [];
    const order = data.all_halls?.length ? data.all_halls : Object.keys(data.halls);
    const out = [];
    for (const hall of order) {
      const seen = new Set();
      const items = [];
      for (const stations of Object.values(data.halls[hall] || {})) {
        for (const list of Object.values(stations)) {
          for (const item of list) {
            if (!item.name.toLowerCase().includes(q)) continue;
            if (includeTags.length > 0 && !includeTags.every((t) => item.tags.includes(t))) continue;
            if (excludeTags.length > 0 && excludeTags.some((t) => item.tags.includes(t))) continue;
            if (seen.has(item.food_item_id)) continue;
            seen.add(item.food_item_id);
            items.push(item);
          }
        }
      }
      if (items.length) {
        items.sort((a, b) => a.name.localeCompare(b.name));
        out.push({ hall, items });
      }
    }
    return out;
  }, [data, q, includeTags, excludeTags]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);

  if (total === 0) {
    return (
      <div className="text-center py-10 text-umd-body text-sm">
        {t('No menu items match "{query}" today.', { query })}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-xs text-umd-body">
        {t(total === 1 ? '{count} item matches "{query}"' : '{count} items match "{query}"', { count: total, query })}
      </div>
      {groups.map((g) => (
        <div key={g.hall} className="space-y-1.5">
          <div className="text-xs font-bold text-umd-black px-1">{g.hall}</div>
          <div className="umd-card rounded-xl divide-y divide-umd-gray-light overflow-hidden">
            {g.items.map((item) => {
              const isFav = favorites.has(item.name);
              const summary = summaries?.[g.hall]?.[item.food_item_id];
              return (
                <div key={item.food_item_id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      onClick={() => onToggleFav(item.name)}
                      className="flex-shrink-0 p-0.5 transition-colors"
                      title={t(isFav ? 'Remove from favorites' : 'Add to favorites')}
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill={isFav ? '#e21833' : 'none'} stroke={isFav ? '#e21833' : '#d1d5db'} strokeWidth={2}>
                        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                      </svg>
                    </button>
                    <button onClick={() => onOpenReviews(item, g.hall)} className="min-w-0 text-left group">
                      <span className="block text-sm text-umd-black truncate group-hover:text-umd-red group-hover:underline">{item.name}</span>
                      {summary?.count > 0 && (
                        <span className="flex items-center gap-1 mt-0.5">
                          <StarRating value={summary.average} size="sm" />
                          <span className="text-[10px] text-umd-gray-dark">
                            {summary.average} ({summary.count})
                          </span>
                        </span>
                      )}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <ItemBadges tags={item.tags} />
                    <NutritionLink url={item.label_url} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function FavoritesModal({ favorites, onRemove, onClose }) {
  const { t } = useLanguage();
  const toast = useToast();
  const sorted = useMemo(() => [...favorites].sort(), [favorites]);
  const [notifyOn, setNotifyOn] = useState(() => getNotifyPref() === 'on');

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function toggleNotify() {
    if (notifyOn) {
      setNotifyOn(false);
      setNotifyPref(false);
      await cancelPendingFavoriteNotifications();
      return;
    }
    const granted = await requestNotifyPermission();
    if (!granted) {
      toast(t('Notifications are blocked. Enable them in Settings for TerpDining.'));
      return;
    }
    setNotifyOn(true);
    setNotifyPref(true);
    scheduleUpcomingFavoriteNotifications(favorites);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white dark:bg-[#1c1c1c] rounded-2xl shadow-2xl w-full max-w-xs max-h-[70vh] flex flex-col">
        <div className="flex items-center justify-between px-4 py-3 border-b border-umd-gray">
          <span className="text-base font-bold text-umd-black">{t('Favorites ({count})', { count: sorted.length })}</span>
          <button onClick={onClose} className="text-umd-gray-dark hover:text-umd-red p-1 rounded-lg hover:bg-umd-gray-light transition-colors" aria-label={t("Close")}>
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {isNativeApp() && (
          <div className="px-4 py-3 border-b border-umd-gray flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-umd-black">{t("Notify me")}</div>
              <div className="text-xs text-umd-body">{t("Get an alert when a favorite is being served")}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-label={t("Notify me")}
              aria-checked={notifyOn}
              onClick={toggleNotify}
              className={`relative w-11 h-6 rounded-full shrink-0 transition-colors ${notifyOn ? 'bg-umd-red' : 'bg-gray-300 dark:bg-gray-600'}`}
            >
              <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform duration-200 ${notifyOn ? 'translate-x-5' : ''}`} />
            </button>
          </div>
        )}

        {sorted.length === 0 ? (
          <p className="text-sm text-umd-body text-center px-6 py-8">{t("No favorites yet. Tap the heart next to any menu item to add it.")}</p>
        ) : (
          <div className="overflow-y-auto divide-y divide-umd-gray-light px-4">
            {sorted.map((name) => (
              <div key={name} className="flex items-center justify-between py-2.5 gap-2">
                <span className="text-sm text-umd-black min-w-0 truncate">{name}</span>
                <button onClick={() => onRemove(name)} className="text-umd-gray-dark hover:text-red-500 p-1 shrink-0" title={t("Remove")}>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MenuPage() {
  const { t, locale } = useLanguage();
  const today = localDateStr();
  const maxDate = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return localDateStr(d);
  })();
  const { menu, patchMenu } = useNavigationState();
  const date = menu.date ?? today;
  const setDate = (v) => patchMenu({ date: v });
  const activeHall = menu.activeHall;
  const setActiveHall = (h) => patchMenu({ activeHall: h });
  const activeMeal = menu.activeMeal;
  const setActiveMeal = (m) => patchMenu({ activeMeal: m, activeMealManuallySelected: true });
  const includeTags = menu.includeTags;
  const excludeTags = menu.excludeTags;
  const searchQuery = menu.searchQuery;
  const setSearchQuery = (v) => patchMenu({ searchQuery: v });
  const showFavManager = menu.showFavManager;
  const setShowFavManager = (v) => patchMenu({ showFavManager: typeof v === 'function' ? v(menu.showFavManager) : v });

  const toast = useToast();
  const { user } = useAuth();
  const [menuResult, setMenuResult] = useState(() => {
    const cached = readCachedMenu(date);
    return cached ? { date, attempt: 0, data: cached, error: '', stale: true } : null;
  });
  const [menuAttempt, setMenuAttempt] = useState(0);
  const loading = menuResult?.date !== date || menuResult?.attempt !== menuAttempt;
  const [wakeMessageKey, setWakeMessageKey] = useState(null);
  const requestKey = `${date}:${menuAttempt}`;
  const showWakeMessage = loading && wakeMessageKey === requestKey;
  const data = loading ? null : menuResult.data;
  const menuError = loading ? '' : menuResult.error;
  const [favorites, setFavorites] = useState(() => new Set());
  const [expandSignal, setExpandSignal] = useState({ version: 0, open: true });
  const [summaries, setSummaries] = useState({});
  const [selectedDish, setSelectedDish] = useState(null);

  // A sleeping Render Free API can take about a minute to answer its first request.
  // Explain the pause only when loading lasts long enough to feel stuck.
  useEffect(() => {
    if (!loading) return undefined;

    const timer = setTimeout(() => setWakeMessageKey(requestKey), 5000);
    return () => clearTimeout(timer);
  }, [loading, requestKey]);

  const openReviews = (item, hall) => setSelectedDish({ item, hall });

  useEffect(() => {
    patchMenu({ favoritesCount: favorites.size });
  }, [favorites, patchMenu]);

  useEffect(() => {
    scheduleUpcomingFavoriteNotifications(favorites);
  }, [favorites]);

  const refreshFavorites = useCallback(async () => {
    if (!user) return;
    try {
      const rows = await apiGet('/api/favorites');
      setFavorites(new Set(rows.map((r) => r.name)));
    } catch { /* ignore */ }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    (async () => {
      try {
        const rows = await apiGet('/api/favorites');
        let next = new Set(rows.map((r) => r.name));
        try {
          const raw = localStorage.getItem('menu_favorites');
          if (raw) {
            const old = JSON.parse(raw);
            for (const n of old) {
              if (typeof n === 'string' && n && !next.has(n)) {
                await apiPost('/api/favorites', { name: n }).catch(() => {});
                next.add(n);
              }
            }
            localStorage.removeItem('menu_favorites');
          }
        } catch { /* ignore migration */ }
        setFavorites(next);
      } catch { /* ignore */ }
    })();
    const onEvt = () => { refreshFavorites(); };
    window.addEventListener('favorites-updated', onEvt);
    return () => window.removeEventListener('favorites-updated', onEvt);
  }, [user, refreshFavorites]);

  // First time a favorite is added in the native app, ask (via the OS prompt) whether
  // they want alerts when a favorite is being served. Their answer becomes the pref;
  // it stays adjustable from the toggle in the favorites modal.
  async function maybeAskNotifyPermission(nextFavorites) {
    if (!isNativeApp() || getNotifyPref() !== null) return;
    const granted = await requestNotifyPermission();
    setNotifyPref(granted);
    if (granted) {
      await scheduleUpcomingFavoriteNotifications(nextFavorites);
      toast(t("You'll get an alert when a favorite is being served"));
    }
  }

  async function toggleFav(name) {
    const had = favorites.has(name);
    if (!user) {
      setFavorites((prev) => {
        const next = new Set(prev);
        if (had) next.delete(name); else next.add(name);
        return next;
      });
      if (!had) {
        toast(t("Favorites won't be saved unless you sign in"));
        maybeAskNotifyPermission(new Set([...favorites, name]));
      }
      return;
    }
    try {
      if (had) await apiDelete(`/api/favorites/${encodeURIComponent(name)}`);
      else await apiPost('/api/favorites', { name });
      await refreshFavorites();
      if (!had) maybeAskNotifyPermission(new Set([...favorites, name]));
    } catch {
      toast(t(had ? "Couldn't remove favorite. Check your connection." : "Couldn't save favorite. Check your connection."));
    }
  }

  async function removeFav(name) {
    if (!user) {
      setFavorites((prev) => {
        const next = new Set(prev);
        next.delete(name);
        return next;
      });
      return;
    }
    try {
      await apiDelete(`/api/favorites/${encodeURIComponent(name)}`);
      await refreshFavorites();
    } catch {
      toast(t("Couldn't remove favorite. Check your connection."));
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    // Cancel the old date's request so slow responses cannot replace a newer menu.
    apiGet(`/api/menu/browse?dt=${date}`, { signal: controller.signal })
      .then((resp) => {
        if (!controller.signal.aborted) {
          saveCachedMenu(date, resp);
          setMenuResult({ date, attempt: menuAttempt, data: resp, error: '', stale: false });
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          const cached = readCachedMenu(date);
          setMenuResult(cached
            ? { date, attempt: menuAttempt, data: cached, error: '', stale: true }
            : { date, attempt: menuAttempt, data: null, error: error.message, stale: false });
        }
      });
    return () => controller.abort();
  }, [date, menuAttempt]);

  // Ratings are scoped per dining hall (the same dish id can be reviewed
  // separately at each hall), so collect item ids grouped by hall.
  const itemIdsByHall = useMemo(() => {
    const map = {};
    if (!data) return map;
    for (const [hall, meals] of Object.entries(data.halls)) {
      const ids = new Set();
      for (const stations of Object.values(meals)) {
        for (const items of Object.values(stations)) {
          for (const it of items) if (it.food_item_id != null) ids.add(it.food_item_id);
        }
      }
      map[hall] = [...ids];
    }
    return map;
  }, [data]);

  const refreshSummaries = useCallback((signal) => {
    const entries = Object.entries(itemIdsByHall).map(async ([hall, ids]) => {
      if (!ids.length) return [hall, {}];
      const resp = await apiGet(
        `/api/reviews/summary?ids=${ids.join(',')}&hall=${encodeURIComponent(hall)}`,
        { signal },
      );
      return [hall, resp || {}];
    });
    return Promise.all(entries)
      .then((rows) => { if (!signal?.aborted) setSummaries(Object.fromEntries(rows)); })
      .catch(() => { /* Ratings are optional; a failed request must not hide the menu. */ });
  }, [itemIdsByHall]);

  useEffect(() => {
    const controller = new AbortController();
    refreshSummaries(controller.signal);
    return () => controller.abort();
  }, [refreshSummaries]);

  // Auto-open the preferred hall (Settings) on first visit; never overrides a hall the
  // user has already picked, since activeHall persists in navigation state.
  useEffect(() => {
    if (!data || activeHall) return;
    const pref = getPreferredHall();
    if (pref && data.halls[pref]) patchMenu({ activeHall: pref });
  }, [data, activeHall, patchMenu]);

  useEffect(() => {
    if (data && activeHall && data.halls[activeHall]) {
      const meals = Object.keys(data.halls[activeHall]);
      const ordered = MEAL_ORDER.filter((m) => meals.includes(m));
      const available = ordered.includes(activeMeal);
      if (!available || !menu.activeMealManuallySelected) {
        const suggested = date === today ? defaultMenuMeal(ordered) : ordered[0] || null;
        if (activeMeal !== suggested || menu.activeMealManuallySelected) {
          patchMenu({ activeMeal: suggested, activeMealManuallySelected: false });
        }
      }
    }
  }, [activeHall, data, activeMeal, date, today, menu.activeMealManuallySelected, patchMenu]);

  function toggleInclude(tag) {
    patchMenu({
      includeTags: includeTags.includes(tag) ? includeTags.filter((t) => t !== tag) : [...includeTags, tag],
    });
  }
  function toggleExclude(tag) {
    patchMenu({
      excludeTags: excludeTags.includes(tag) ? excludeTags.filter((t) => t !== tag) : [...excludeTags, tag],
    });
  }

  const filteredStations = useMemo(() => {
    if (!data || !activeHall || !activeMeal) return {};
    const raw = data.halls[activeHall]?.[activeMeal] || {};
    if (includeTags.length === 0 && excludeTags.length === 0) return raw;
    const result = {};
    for (const [station, items] of Object.entries(raw)) {
      const filtered = items.filter((item) => {
        if (includeTags.length > 0 && !includeTags.every((t) => item.tags.includes(t))) return false;
        if (excludeTags.length > 0 && excludeTags.some((t) => item.tags.includes(t))) return false;
        return true;
      });
      if (filtered.length > 0) result[station] = filtered;
    }
    return result;
  }, [data, activeHall, activeMeal, includeTags, excludeTags]);

  const filteredCount = Object.values(filteredStations).reduce((s, items) => s + items.length, 0);
  const hallsWithData = data ? Object.keys(data.halls) : [];
  const halls = data
    ? (data.all_halls && data.all_halls.length > 0 ? data.all_halls : Object.keys(data.halls).sort())
    : [];
  const hallHasData = Boolean(activeHall && data?.halls[activeHall]);
  const meals = data && activeHall && data.halls[activeHall]
    ? MEAL_ORDER.filter((m) => Object.keys(data.halls[activeHall]).includes(m)) : [];
  const tooFarAhead = isTooFarAhead(date, today, data?.latest_date);
  return (
    <div className="umd-container px-4 py-6 space-y-5">
      {!loading && menuResult?.stale && (
        <p role="status" className="text-sm text-umd-body">
          {t("Showing this device’s saved menu while the server reconnects.")}
        </p>
      )}
      {loading ? (
        <MenuSkeleton showWakeMessage={showWakeMessage} />
      ) : menuError ? (
        <div className="py-16 text-center space-y-4">
          <h2 className="text-2xl umd-hero-title">{t("Unable to load the menu")}</h2>
          <p role="alert" className="text-sm text-umd-body">{t(menuError)}</p>
          <button onClick={() => setMenuAttempt((value) => value + 1)} className="min-h-11 px-4 py-2 rounded-lg bg-umd-red text-white font-semibold">{t("Try again")}</button>
        </div>
      ) : !data || hallsWithData.length === 0 ? (
        <div className="flex flex-col items-center text-center py-16 px-4">
          <div className="text-6xl mb-4">🐢</div>
          <h2 className="text-2xl umd-hero-title text-umd-black mb-2">
            {t(tooFarAhead ? 'No Menu' : 'Terps are enjoying their break!')}
          </h2>
          <p className="text-umd-body text-sm max-w-md mb-6">
            {tooFarAhead ? (
              t('UMD has not posted menus for this date.')
            ) : date === today ? (
              <>
                {t('No menus posted for today.')}
              </>
            ) : (
              <>
                {t('No menus posted for this day.')}
              </>
            )}
          </p>

          <div className="flex items-center gap-2 mb-4">
            <button
              onClick={() => {
                const d = new Date(date + 'T12:00:00');
                d.setDate(d.getDate() - 1);
                setDate(localDateStr(d));
              }}
              className="p-2 rounded-lg hover:bg-umd-gray-light transition-colors"
              title={t("Previous day")}
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <input
              type="date" aria-label={t("Menu date")}
              value={date}
              max={maxDate}
              onChange={(e) => { if (e.target.value) setDate(e.target.value); }}
              className="bg-white dark:bg-[#1c1c1c] text-umd-black border border-umd-gray rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red"
            />
            <button
              onClick={() => {
                const d = new Date(date + 'T12:00:00');
                d.setDate(d.getDate() + 1);
                setDate(localDateStr(d));
              }}
              className="p-2 rounded-lg hover:bg-umd-gray-light transition-colors"
              title={t("Next day")}
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>

          {date !== today && (
            <button
              onClick={() => setDate(today)}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-umd-red text-white hover:bg-umd-red-dark transition-colors"
            >
              {t("Back to today")}
            </button>
          )}
        </div>
      ) : !activeHall ? (
        <div className="flex flex-col items-center py-16 px-4 text-center">
          <div className="text-5xl mb-4">🐢</div>
          <h1 className="text-3xl sm:text-4xl umd-hero-title text-umd-black mb-2 text-balance">{formatDisplayDate(date, today, locale, t)}</h1>
          <p className="text-umd-body text-sm mb-8">{t("Pick a dining hall to see what's cooking")}</p>
          <div className="flex flex-wrap gap-3 justify-center">
            {halls.map((h) => {
              const closed = !data.halls[h];
              const hours = !closed ? hallHoursLabel(Object.keys(data.halls[h]), locale) : null;
              return (
                <button key={h} onClick={() => setActiveHall(h)}
                  className={`px-6 py-4 rounded-xl text-base font-bold umd-card transition-colors ${
                    closed ? 'opacity-60 hover:border-umd-gray-dark' : 'hover:border-umd-red hover:text-umd-red'
                  }`}>
                  {h}
                  {closed ? (
                    <span className="block text-[11px] font-medium text-umd-gray-dark mt-0.5">{t("No menu today")}</span>
                  ) : hours && (
                    <span className="block text-[11px] font-medium text-umd-gray-dark mt-0.5">{hours}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <h1 className="text-2xl sm:text-4xl umd-hero-title text-umd-black">{formatDisplayDate(date, today, locale, t)}</h1>
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button
                onClick={() => {
                  const d = new Date(date + 'T12:00:00');
                  d.setDate(d.getDate() - 1);
                  setDate(localDateStr(d));
                }}
                aria-label={t("Previous day")}
                className="p-1.5 sm:p-2 rounded-lg transition-colors hover:bg-umd-gray-light">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
              </button>
              <input type="date" aria-label={t("Menu date")} value={date} max={maxDate}
                onChange={(e) => { if (e.target.value) setDate(e.target.value); }}
                className="bg-white dark:bg-[#1c1c1c] text-umd-black border border-umd-gray rounded-lg px-2 sm:px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-umd-red" />
              <button onClick={() => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + 1); setDate(localDateStr(d)); }}
                aria-label={t("Next day")}
                className="p-1.5 sm:p-2 hover:bg-umd-gray-light rounded-lg transition-colors">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
              </button>
              {date !== today && (
                <button onClick={() => setDate(today)} className="text-xs text-umd-red font-semibold hover:underline ml-1">{t("Return to today")}</button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {halls.map((h) => {
              const hOpen = data.halls[h];
              const hHours = hOpen ? hallHoursLabel(Object.keys(data.halls[h]), locale) : null;
              const active = activeHall === h;
              return (
                <button key={h} onClick={() => setActiveHall(h)}
                  className={`px-4 py-2 rounded-lg text-sm font-semibold text-left transition-colors ${
                    active ? 'bg-umd-red text-white' : 'bg-white dark:bg-[#1c1c1c] text-umd-black border border-umd-gray hover:border-umd-red hover:text-umd-red'
                  }`}>
                  <span className="block">{h}</span>
                  {hOpen ? (
                    hHours && (
                      <span className={`block text-[10px] font-medium mt-0.5 ${active ? 'text-white/80' : 'text-umd-gray-dark'}`}>{hHours}</span>
                    )
                  ) : (
                    <span className={`block text-[10px] font-medium mt-0.5 ${active ? 'text-white/80' : 'text-umd-gray-dark'}`}>{t("No menu today")}</span>
                  )}
                </button>
              );
            })}
          </div>

          {!hallHasData ? (
            <div className="flex flex-col items-center text-center py-16 px-4">
              <div className="text-6xl mb-4">🐢</div>
              <h2 className="text-2xl umd-hero-title text-umd-black mb-2">{t("No menu data available")}</h2>
              <p className="text-umd-body text-sm max-w-md">
                {t('Menu data isn’t available for {hall} on this date. Try another date or dining hall.', { hall: activeHall })}
              </p>
            </div>
          ) : (
            <>
              <p className="text-xs text-umd-body">{t('Dish and station names are shown as published by UMD. Search using these names.')}</p>
              <SearchBar value={searchQuery} onChange={setSearchQuery} />

              {searchQuery.trim() ? (
                <SearchResults
                  data={data}
                  query={searchQuery}
                  includeTags={includeTags}
                  excludeTags={excludeTags}
                  favorites={favorites}
                  onToggleFav={toggleFav}
                  summaries={summaries}
                  onOpenReviews={openReviews}
                />
              ) : (
                <>
                  <FavoritesAlert data={data} favorites={favorites} />

                  {meals.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {meals.map((m) => {
                        const serving = date === today && isServingNow(m);
                        return (
                          <button key={m} onClick={() => setActiveMeal(m)}
                            className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                              activeMeal === m ? 'bg-umd-red text-white' : 'bg-umd-gray-light text-umd-body hover:bg-umd-gray'
                            }`}
                            title={serving ? t('Serving now') : undefined}>
                            {serving && <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />}
                            {t(m)}
                            <span className="font-normal opacity-70">{mealTimeLabel(m, locale)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <FilterBar includeTags={includeTags} excludeTags={excludeTags}
                    onToggleInclude={toggleInclude} onToggleExclude={toggleExclude}
                    onClear={() => { patchMenu({ includeTags: [], excludeTags: [] }); }} />

                  <div className="flex items-center justify-between">
                    <div className="text-xs text-umd-body">
                      {(includeTags.length > 0 || excludeTags.length > 0) && (
                        <>{t('Showing {count} items matching filters', { count: filteredCount })}</>
                      )}
                    </div>
                    {Object.keys(filteredStations).length > 1 && (
                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => setExpandSignal((s) => ({ version: s.version + 1, open: true }))}
                          className="text-xs text-umd-body hover:text-umd-red hover:underline"
                        >
                          {t("Expand all")}
                        </button>
                        <button
                          onClick={() => setExpandSignal((s) => ({ version: s.version + 1, open: false }))}
                          className="text-xs text-umd-body hover:text-umd-red hover:underline"
                        >
                          {t("Collapse all")}
                        </button>
                      </div>
                    )}
                  </div>

                  {Object.keys(filteredStations).length > 0 ? (
                    <div className="columns-1 md:columns-2 xl:columns-3 gap-3">
                      {Object.keys(filteredStations).sort().map((station) => (
                        <div key={station} className="break-inside-avoid mb-3">
                          <StationGroup station={station} hall={activeHall} items={filteredStations[station]} favorites={favorites} onToggleFav={toggleFav} expandSignal={expandSignal} summaries={summaries} onOpenReviews={openReviews} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-center py-8 text-umd-body text-sm">{t("No items match the current filters.")}</div>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}

      {showFavManager && <FavoritesModal
        favorites={favorites}
        onRemove={removeFav}
        onClose={() => setShowFavManager(false)}
      />}

      <DishReviewsModal
        open={selectedDish != null}
        foodItemId={selectedDish?.item?.food_item_id}
        foodName={selectedDish?.item?.name}
        labelUrl={selectedDish?.item?.label_url}
        hall={selectedDish?.hall}
        onClose={() => setSelectedDish(null)}
        onChanged={refreshSummaries}
      />
    </div>
  );
}
