import { Link } from "react-router";
import { Trans } from "react-i18next";
import styles from "./LiensLegaux.module.css";

// Pied de page des pages connectées (Layout, page table) : les conditions
// d'utilisation et la politique de confidentialité, à un clic de partout.
// Même phrase que sur la connexion (legal.conditionsEtPolitique).
export function LiensLegaux() {
    return (
        <footer className={styles.pied}>
            <p className={`${styles.texte} typo-legende`}>
                <Trans
                    i18nKey="legal.conditionsEtPolitique"
                    components={{
                        conditions: <Link to="/terms" className={styles.lien} />,
                        confidentialite: <Link to="/privacy" className={styles.lien} />,
                    }}
                />
            </p>
        </footer>
    );
}
