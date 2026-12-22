import type { OptionSelecteur } from '@/design-system/composites/Selecteur';
import { LANGUAGES, type Language } from '@transcendence/shared';

// Chaque langue écrite dans sa propre langue. Record<Language, …> : une langue
// ajoutée dans shared sans son libellé ne compile pas.
const LIBELLES_LANGUES: Record<Language, string> = {
  en: 'English',
  fr: 'Français',
  de: 'Deutsch',
};

// Même ordre que LANGUAGES (shared) : c'est là qu'on choisit l'ordre du sélecteur.
export const LANGUES: OptionSelecteur[] = LANGUAGES.map((valeur) => ({
  valeur,
  libelle: LIBELLES_LANGUES[valeur],
}));
