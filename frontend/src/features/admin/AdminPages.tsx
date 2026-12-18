import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useCurrentUser } from './useCurrentUser';
import { Badge } from '@/design-system';
import styles from './Admin.module.css';

// /admin: casinos geres par l'utilisateur
export function AdminHomePage() {
	const { t } = useTranslation();
	const user = useCurrentUser();
	if (!user) return null;

	return (
		<>
			<h1 className="typo-titre-1">{t('admin.mesCasinos')}</h1>
			{user.memberships.length === 0 ? (
				<p>{t('admin.aucunCasino')}</p>
			) : (
				<ul className={styles.liste}>
					{user.memberships.map((m) => (
						<li key={m.casinoId}>
							<Link to={`/admin/casinos/${m.casinoId}`} className={styles.carte}>
								<span className="typo-texte-fort">{m.casinoName}</span>
								<Badge variante={m.role === 'OWNER' ? 'info' : 'neutre'}>
									{t(`admin.membres.role.${m.role}`)}
								</Badge>
								{m.casinoName} · {t(`admin.membres.role.${m.role}`)}
							</Link>
						</li>
					))}
				</ul>
			)}
		</>
	);
}
