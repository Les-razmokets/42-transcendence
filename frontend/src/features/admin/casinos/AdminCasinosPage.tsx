import { useEffect, useState } from "react";
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { PublicCasino } from '@transcendence/shared';
import { Bouton, Notification } from '@/design-system';
import { ApiError } from '@/lib/api';
import { useCurrentUser } from '../useCurrentUser';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { deleteCasino, getCasinos } from './api';
import { cleErreurCasino } from './errors';
import styles from './Casinos.module.css';

export function AdminCasinosPage() {
	const { t } = useTranslation();
	const user = useCurrentUser();

	const [casinos, setCasinos] = useState<PublicCasino[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [enCours, setEnCours] = useState<string | null>(null);
	const [aSupprimer, setASupprimer] = useState<PublicCasino | null>(null);

	const estAdmin = user?.role === 'ADMIN';

	useEffect(() => {
		if (!estAdmin)
			return;
		let annule = false;

		async function charger() {
			try {
				const liste = await getCasinos();
				if (!annule)
					setCasinos(liste);
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		charger();
		return () => { annule = true; };
	}, [estAdmin]);

	if (!user)
		return null;
	if (!estAdmin)
		return <p>{t('admin.accesRefuse')}</p>;

	async function recharger() {
		try {
			setCasinos(await getCasinos());
			setErreurChargement(false);
		}
		catch {
			setErreurChargement(true);
		}
	}

	async function supprimer(casino: PublicCasino) {
		setASupprimer(null);
		setErreurAction(null);
		setEnCours(casino.id);
		try {
			await deleteCasino(casino.id);
			setCasinos((liste) => liste?.filter((c) => c.id !== casino.id) ?? null);
		}
		catch (err) {
			setErreurAction(t(cleErreurCasino(err, 'suppression')));
			if (err instanceof ApiError && err.status === 404)
				await recharger();
		}
		finally {
			setEnCours(null);
		}
	}

	return (
		<section className={styles.page}>
			<h1 className="typo-titre-1">{t('admin.casinos')}</h1>

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}
			{erreurChargement && (
				<Notification variante="erreur">{t('admin.ecranCasinos.aucun')}</Notification>
			)}

			{casinos?.length === 0 && (
				<p className="typo-texte-base">{t('admin.ecranCasinos.aucun')}</p>
			)}

			{casinos && casinos.length > 0 && (
				<ul className={styles.liste}>
					{casinos.map((c) => (
						<li key={c.id} className={styles.ligne}>
							<div className={styles.info}>
								<Link to={`/admin/casinos/${c.id}`} className={`${styles.nom} typo-texte-fort`}>
									{c.name}
								</Link>
								<span className={`${styles.secondaire} typo-texte-petit`}>
									{c.address}, {c.city}
								</span>
							</div>
							<Bouton
								type="button"
								variante="secondaire"
								disabled={enCours === c.id}
								aria-label={t('admin.ecranCasinos.supprimerQui', {npm: c.name})}
								onClick={() => setASupprimer(c)}
							>
								{t('admin.ecranCasinos.supprimer')}
							</Bouton>
						</li>
					))}
				</ul>
			)}

			{aSupprimer && (
				<ModaleConfirmation
					titre={t('admin.ecranCasinos.titreSuppression')}
					message={t('admin.ecranCasinos.confirmerSuppression', {nom: aSupprimer.name})}
					libelleConfirmer={t('admin.ecranCasinos.confirmerSupprimer')}
					libelleAnnuler={t('admin.ecranCasinos.annuler')}
					onConfirmer={() => supprimer(aSupprimer)}
					onAnnuler={() => setASupprimer(null)}
				/>
			)}
		</section>
	);
}
