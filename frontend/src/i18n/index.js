// src/i18n/index.js -- I18N_V1 (9.12.2026)
// Prevod interfejsa (i18next). Jezici: en (podrazumevani) i sr (latinica, ekavica).
// Tekstovi su u locales/<jezik>.json, kljucevi po znacenju (npr. "nav.servers").
// Jezik korisnika je u bazi (users.language); pre prijave vazi poslednji izabrani u ovom pregledacu.
// Mnozina: kljuc_one / kljuc_few / kljuc_other (srpski ima tri oblika, engleski dva).
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';
import sr from './locales/sr.json';

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'sr', label: 'Srpski' },
];
const SUPPORTED = LANGUAGES.map(l => l.code);
const LS_KEY = 'sm-lang';

function initialLanguage() {
  try {
    const auth = JSON.parse(localStorage.getItem('sm-auth') || '{}')?.state?.user;
    if (SUPPORTED.includes(auth?.language)) return auth.language;
    const ls = localStorage.getItem(LS_KEY);
    if (SUPPORTED.includes(ls)) return ls;
  } catch {}
  return 'en';
}

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, sr: { translation: sr } },
  lng: initialLanguage(),
  fallbackLng: 'en',
  supportedLngs: SUPPORTED,
  interpolation: { escapeValue: false },   // React vec escapuje
  returnNull: false,
});

const applyDocLang = (lng) => {
  document.documentElement.lang = lng;
  try { localStorage.setItem(LS_KEY, lng); } catch {}
};
applyDocLang(i18n.language);
i18n.on('languageChanged', applyDocLang);

// Format datuma/vremena je ISTI na oba jezika (9.12.2026. 14:05) -- dateLocale() je uvek srpski.
// Samo nazivi dana i meseci (weekday / month: 'long'|'short') idu po jeziku -> nameLocale().
export const dateLocale = () => 'sr-Latn-RS';
export const nameLocale = () => (i18n.language === 'sr' ? 'sr-Latn-RS' : 'en-GB');

export default i18n;
