import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

export function NotFoundPage() {
  const { t } = useTranslation();

  return (
    <>
      <h1>404</h1>
      <p>{t('introuvable.titre')}</p>
      <Link to="/">{t('introuvable.lien')}</Link>
    </>
  );
}
