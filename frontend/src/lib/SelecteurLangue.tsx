import { useTranslation } from "react-i18next";
import { Selecteur } from "@/design-system/composites/Selecteur";
import { LANGUES } from "./langues";


export function SelecteurLangue() {
  const { t, i18n } = useTranslation();

  return (
    <Selecteur
      libelle={t('commun.langue')}
      name="langue"
      options={LANGUES}
      valeur={i18n.resolvedLanguage ?? 'en'}
      onChange={(lng) => i18n.changeLanguage(lng)}
    />
  );
}