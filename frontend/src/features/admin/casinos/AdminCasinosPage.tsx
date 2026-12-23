import { useEffect, useState, type SubmitEvent } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { PublicCasino } from '@transcendence/shared';
import { Bouton, Notification, ChampSaisie } from '@/design-system';
import { ApiError } from '@/lib/api';
import { useCurrentUser } from '../useCurrentUser';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { deleteCasino, getCasinos, createCasino } from './api';
import { cleErreurCasino } from './errors';
import styles from './Casinos.module.css';

// page des casinos (ADMIN seulement) : liste, creation et suppression
export function AdminCasinosPage() {
	const { t } = useTranslation();
	const user = useCurrentUser();

	const [casinos, setCasinos] = useState<PublicCasino[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [enCours, setEnCours] = useState<string | null>(null);
	const [aSupprimer, setASupprimer] = useState<PublicCasino | null>(null);

	const [nom, setNom] = useState('');
	const [ville, setVille] = useState('');
	const [adresse, setAdresse] = useState('');
	const [erreurCreation, setErreurCreation] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);
	const [cree, setCree] = useState<PublicCasino | null>(null);

	const estAdmin = user?.role === 'ADMIN';

	useEffect(() => {
		if (!estAdmin)
			return;
		let annule = false;

		// charge la liste des casinos a l'ouverture de la page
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

	// recharge la liste apres une action (garde l'ancienne si ca echoue)
	async function recharger() {
		try {
			setCasinos(await getCasinos());
			setErreurChargement(false);
		}
		catch {
			setErreurChargement(true);
		}
	}

	// verifie les 3 champs, cree le casino, l'ajoute a la liste et vide le formulaire
	async function creer(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurAction(null);
		setErreurCreation(null);
		setCree(null);

		const casino = {name: nom.trim(), city: ville.trim(), address: adresse.trim()};
		if (!casino.name || !casino.address || !casino.city) {
			setErreurCreation(t('admin.ecranCasinos.erreurChampsVides'));
			return;
		}

		setEnvoi(true);
		try {
			const nouveau = await createCasino(casino);
			setCasinos((liste) => [...liste ?? [], nouveau]);
			setCree(nouveau);
			setNom('');
			setVille('');
			setAdresse('');
		}
		catch(err) {
			setErreurCreation(t(cleErreurCasino(err, 'creation')));
		}
		finally {
			setEnvoi(false);
		}
	}

	// supprime le casino puis le retire de la liste ; 404 = deja supprime, on recharge
	async function supprimer(casino: PublicCasino) {
		setASupprimer(null);
		setErreurAction(null);
		setCree(null);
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

			<form className={styles.formulaire} onSubmit={creer} noValidate>
				<h2 className="typo-titre-3">{t('admin.ecranCasinos.nouveau')}</h2>
				<ChampSaisie
					libelle={t('admin.ecranCasinos.nom')}
					autoComplete="off"
					maxLength={50}
					value={nom}
					onChange={(e) => setNom(e.target.value)}
				/>
				<ChampSaisie
					libelle={t('admin.ecranCasinos.ville')}
					autoComplete="off"
					maxLength={50}
					value={ville}
					onChange={(e) => setVille(e.target.value)}
				/>
				<ChampSaisie
					libelle={t('admin.ecranCasinos.adresse')}
					autoComplete="off"
					maxLength={50}
					value={adresse}
					onChange={(e) => setAdresse(e.target.value)}
				/>
				{erreurCreation && <Notification variante="erreur">{erreurCreation}</Notification>}
				<Bouton
					type="submit"
					disabled={envoi}
					className={styles.bouton}
				>
					{envoi ? t('admin.ecranCasinos.creation') : t('admin.ecranCasinos.creer')}
				</Bouton>
			</form>

			{cree && (
				<Notification>
					{t('admin.ecranCasinos.cree', {nom: cree.name})}{' '}
					<Link to={`/admin/casinos/${cree.id}/members`} className={styles.nom}>
						{t('admin.ecranCasinos.ajouterProprietaire')}
					</Link>
				</Notification>
			)}

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}
			{erreurChargement && (
				<Notification variante="erreur">{t('admin.ecranCasinos.erreurChargement')}</Notification>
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
								aria-label={t('admin.ecranCasinos.supprimerQui', {nom: c.name})}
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
