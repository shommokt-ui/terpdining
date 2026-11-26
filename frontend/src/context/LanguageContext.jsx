import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { getSavedLanguage, LANGUAGE_KEY, localeFor, normalizeLanguage, saveLanguage, translate } from '../i18n';

const LanguageContext = createContext(null);

export function LanguageProvider({ children }) {
  const [language, updateLanguage] = useState(getSavedLanguage);
  const setLanguage = useCallback((nextLanguage) => {
    const next = normalizeLanguage(nextLanguage);
    saveLanguage(next);
    updateLanguage(next);
  }, []);
  const t = useCallback((source, values) => translate(language, source, values), [language]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  useEffect(() => {
    function syncLanguage(event) {
      if (event.key === LANGUAGE_KEY || event.key === null) updateLanguage(getSavedLanguage());
    }
    window.addEventListener('storage', syncLanguage);
    return () => window.removeEventListener('storage', syncLanguage);
  }, []);

  const value = useMemo(() => ({ language, locale: localeFor(language), setLanguage, t }), [language, setLanguage, t]);
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  return useContext(LanguageContext);
}
