import { NavLink, Outlet, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Notification } from '@/design-system';
import { useCurrentUser } from './useCurrentUser';
import { canManageCasino, getCasinoAccess } from './access';
import { useStaffRoom } from './useStaffRoom';
import styles from './Admin.module.css';

// classe de l'onglet : surligne celui de la page ouverte
const classeLien = ({ isActive }: { isActive: boolean }) =>
  isActive ? `${styles.lien} ${styles.actif}` : styles.lien;

// cadre d'un casino : onglets + page ouverte, et entree dans la salle staff du casino (temps reel)
export function CasinoLayout() {
  const { t } = useTranslation();
  const user = useCurrentUser();
  const { casinoId = '' } = useParams();
  const access = user ? getCasinoAccess(user, casinoId) : null;
  const erreurTempsReel = useStaffRoom(casinoId, access !== null);

  if (!user) return null;

  if (access === null) {
    return <p>{t('admin.accesRefuse')}</p>;
  }

  const base = `/admin/casinos/${casinoId}`;

  return (
    <>
      <nav aria-label={t('admin.menuCasino')} className={styles.onglets}>
        <NavLink to={base} end className={classeLien}>
          {t('admin.tables')}
        </NavLink>
        <NavLink to={`${base}/reservations`} className={classeLien}>
          {t('admin.reservations')}
        </NavLink>
        <NavLink to={`${base}/members`} className={classeLien}>
          {t('admin.personnel')}
        </NavLink>
        <NavLink to={`${base}/stats`} className={classeLien}>
          {t('admin.statistiques')}
         </NavLink>
        {canManageCasino(access) && (
          <NavLink to={`${base}/settings`} className={classeLien}>
            {t('admin.reglages')}
          </NavLink>
        )}
      </nav>
      {erreurTempsReel && (
        <Notification variante="erreur">
          {t('admin.tempsReel')} {t(`ws.erreurs.${erreurTempsReel}`)}
        </Notification>
      )}
      <Outlet />
    </>
  );
}
