import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { LANGUAGES, DEFAULT_LANGUAGE } from '@transcendence/shared';
import fr from '../locales/fr.json';
import en from '../locales/en.json';
import de from '../locales/de.json';
import LanguageDetector from 'i18next-browser-languagedetector';

i18n.on('languageChanged', (lng) => {
    document.documentElement.lang = i18n.resolvedLanguage || lng;
});

i18n.use(initReactI18next).use(LanguageDetector).init({
    resources: {
        fr: {translation: fr},
        en: {translation: en},
        de: {translation: de},
    },
    supportedLngs: LANGUAGES,
    fallbackLng: DEFAULT_LANGUAGE,
    detection: {
        order: ['localStorage', 'navigator'],
        caches: ['localStorage'],
    },
    interpolation: { escapeValue: false},
});

export default i18n;