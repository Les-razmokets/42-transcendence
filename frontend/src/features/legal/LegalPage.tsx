import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Bandes, Logo } from "@/design-system";
import { CONTACT_LEGAL } from "./contact";
import styles from "./LegalPage.module.css";

export type PageProp = {
  type: "confidentialite" | "conditions"
};

type LegalSection = {
  titre: string;
  texte?: string;
  liste?: Record<string, string>;
};

// Pages /privacy et /terms : publiques, hors du Layout, donc elles ont
// leur propre cadre (logo + bandes, comme la 404).
export function LegalPage({ type }: PageProp) {
  const { t } = useTranslation();

  const sections = t(`legal.${type}.sections`, {
    returnObjects: true,
    email: CONTACT_LEGAL,
  }) as Record<string, LegalSection>;

  return (
    <div className={styles.page}>
      <article className={styles.contenu}>
        <div className={styles.cadre}>
          <Logo taille="xl" />
          <Bandes variante="epaisse" />
        </div>

        <Link to="/" className={`${styles.retour} typo-texte-petit`}>{t('legal.retour')}</Link>

        <header className={styles.entete}>
          <h1 className="typo-titre-1">{t(`legal.${type}.titre`)}</h1>
          <p className={`${styles.date} typo-legende`}>{t('legal.miseAJour')}</p>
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
    </div>
  );
}
