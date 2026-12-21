import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Bandes, Logo } from "@/design-system";
import { LegalContenu, type PageProp } from "./LegalContenu";
import styles from "./LegalPage.module.css";

export type { PageProp };

// Pages /privacy et /terms : publiques, hors du Layout, donc elles ont
// leur propre cadre (logo + bandes, comme la 404).
export function LegalPage({ type }: PageProp) {
  const { t } = useTranslation();

  return (
    <div className={styles.page}>
      <div className={styles.contenu}>
        <div className={styles.cadre}>
          <Logo taille="xl" />
          <Bandes variante="epaisse" />
        </div>

        <Link to="/" className={`${styles.retour} typo-texte-petit`}>
          {t("legal.retour")}
        </Link>

        <LegalContenu type={type} />
      </div>
    </div>
  );
}
