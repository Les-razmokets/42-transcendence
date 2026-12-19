import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Bandes, Logo } from '@/design-system';
import bouton from '@/design-system/primitives/Bouton/Bouton.module.css';
import styles from './NotFoundPage.module.css';

// Page 404 : URL inconnue, et table introuvable (TablePage la réutilise).
// Elle a son propre cadre (logo + bandes, comme la page de connexion) : elle
// s'affiche pareil connecté ou non, et aussi dans TablePage, qui n'est pas
// dans le Layout.
// Le retour au lobby est un vrai lien (on navigue), avec l'apparence du
// bouton principal du design system (Bouton n'existe qu'en <button>).
export function NotFoundPage() {
  const { t } = useTranslation();

  return (
    <div className={styles.page}>
      <div className={styles.contenu}>
        <Logo variante="xl" />
        <Bandes variante="epaisse" />

        <div className={styles.entete}>
          <p className={`${styles.code} typo-legende`}>404</p>
          <h1 className="typo-titre-2">{t('introuvable.titre')}</h1>
          <p className={`${styles.secondaire} typo-texte-petit`}>{t('introuvable.texte')}</p>
        </div>

        <Link to="/" className={`${bouton.bouton} ${bouton.principal} typo-texte-fort ${styles.lien}`}>
          {t('erreur.lien')}
        </Link>
      </div>
    </div>
  );
}
