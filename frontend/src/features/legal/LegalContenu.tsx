import { useTranslation } from "react-i18next";
import { CONTACT_LEGAL } from "./contact";
import styles from "./LegalContenu.module.css";

export type PageProp = {
  type: "confidentialite" | "conditions";
};

type LegalSection = {
  titre: string;
  texte?: string;
  liste?: Record<string, string>;
};

export function LegalContenu({ type }: PageProp) {
  const { t } = useTranslation();

  const sections = t(`legal.${type}.sections`, {
    returnObjects: true,
    email: CONTACT_LEGAL,
  }) as Record<string, LegalSection>;

  return (
    <article className={styles.contenu}>
      <header className={styles.entete}>
        <h1 className="typo-titre-1">{t(`legal.${type}.titre`)}</h1>
        <p className={`${styles.date} typo-legende`}>{t("legal.miseAJour")}</p>
        <p className="typo-texte-base">{t(`legal.${type}.intro`)}</p>
      </header>

      {Object.entries(sections).map(([key, section]) => (
        <section key={key} className={styles.section}>
          <h2 className="typo-titre-3">{section.titre}</h2>
          {section.texte && <p className="typo-texte-base">{section.texte}</p>}
          {section.liste && (
            <ul className={`${styles.liste} typo-texte-base`}>
              {Object.entries(section.liste).map(([itemKey, itemText]) => (
                <li key={itemKey}>{itemText}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </article>
  );
}
