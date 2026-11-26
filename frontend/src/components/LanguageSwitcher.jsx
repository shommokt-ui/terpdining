import { useId } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { LANGUAGES } from '../i18n';

function GlobeIcon({ className }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path strokeLinecap="round" d="M3 12h18M12 3c2.5 2.6 3.75 5.6 3.75 9S14.5 18.4 12 21M12 3C9.5 5.6 8.25 8.6 8.25 12S9.5 18.4 12 21" />
    </svg>
  );
}

function ChevronIcon({ className }) {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" className={className} aria-hidden="true">
      <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
    </svg>
  );
}

function Options() {
  return LANGUAGES.map(({ code, label }) => <option key={code} value={code} lang={code}>{label}</option>);
}

export default function LanguageSwitcher({ compact = false, onRed = false }) {
  const { language, setLanguage, t } = useLanguage();
  const id = useId();
  const current = LANGUAGES.find(({ code }) => code === language) ?? LANGUAGES[0];
  const onChange = (event) => setLanguage(event.target.value);

  if (compact) {
    // Styled pill with the native <select> stretched invisibly over it, so a tap
    // still opens the platform's own picker (iOS wheel, Android dialog).
    const pillClass = onRed
      ? 'bg-black/20 text-white group-hover:bg-black/30 group-focus-within:ring-white'
      : 'bg-gray-200 text-umd-black dark:bg-[#3a3a3a] group-hover:bg-gray-300 dark:group-hover:bg-[#474747] group-focus-within:ring-umd-red';
    return (
      <div className="group relative shrink-0">
        <label htmlFor={id} className="sr-only">{t('Language')}</label>
        <div
          className={`flex items-center gap-1 h-7 pl-2 pr-1.5 rounded-full text-xs font-bold tracking-wide transition-colors group-focus-within:ring-2 ${pillClass}`}
          aria-hidden="true"
        >
          <GlobeIcon className="w-3.5 h-3.5" />
          <span lang={current.code}>{current.short}</span>
          <ChevronIcon className="w-3.5 h-3.5 opacity-70" />
        </div>
        <select
          id={id}
          value={language}
          onChange={onChange}
          title={t('Language')}
          className="absolute -inset-y-2 inset-x-0 w-full opacity-0 cursor-pointer appearance-none"
        >
          <Options />
        </select>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <label htmlFor={id} className="block text-sm font-semibold text-umd-black">
        {t('Language')}
      </label>
      <select
        id={id}
        value={language}
        onChange={onChange}
        className="min-h-11 w-full rounded-lg border border-umd-gray bg-white dark:bg-[#1c1c1c] px-2 text-sm text-umd-black focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-umd-red"
      >
        <Options />
      </select>
      <p className="text-xs text-umd-body">{t('Saved on this device. Available without an account.')}</p>
    </div>
  );
}
