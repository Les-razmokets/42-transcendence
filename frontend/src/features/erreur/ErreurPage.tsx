import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function ErreurPage() {
  const { t } = useTranslation();

  return (
    <>
      <h1>{t('erreur.message')}</h1>
      <Link to="/">{t('erreur.lien')}</Link>
    </>
  );
}
