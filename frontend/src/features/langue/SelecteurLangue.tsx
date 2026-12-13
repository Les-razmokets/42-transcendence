import { useTranslation } from "react-i18next";
import { Selecteur, type OptionSelecteur } from "@/design-system/composites/Selecteur";

// Noms volontairement en dur, hors des fichiers de traduction : chaque langue est
// écrite dans sa propre langue (« Deutsch », jamais « Allemand ») pour qu'un
// utilisateur retrouve la sienne même s'il ne lit pas la langue affichée.
const LANGUAGES: OptionSelecteur[] = [
  { valeur: 'en', libelle: 'English' },
  { valeur: 'fr', libelle: 'Français' },
  { valeur: 'de', libelle: 'Deutsch' },
];

export function SelecteurLangue() {
  const { t, i18n } = useTranslation();

  return (
    <Selecteur
      libelle={t('commun.langue')}
      name="langue"
      options={LANGUAGES}
      valeur={i18n.resolvedLanguage ?? 'en'}
      onChange={(lng) => i18n.changeLanguage(lng)}
    />
  );
}