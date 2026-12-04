import { useTranslation } from "react-i18next";

// Noms volontairement en dur, hors des fichiers de traduction : chaque langue est
// écrite dans sa propre langue (« Deutsch », jamais « Allemand ») pour qu'un
// utilisateur retrouve la sienne même s'il ne lit pas la langue affichée.
const LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
];

export function SelecteurLangue() {
  const { t, i18n } = useTranslation();

  return (
    <select
      aria-label={t('commun.langue')}
      value={i18n.resolvedLanguage}
      onChange={(e) => i18n.changeLanguage(e.target.value)}
    >
      {LANGUAGES.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.name}
        </option>
      ))}
    </select>
  );
}