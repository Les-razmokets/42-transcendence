import { useEffect, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, ChampSaisie, Notification } from '@/design-system';
import { useSession } from '@/lib/session/contexte';
import { canManageCasino, getCasinoAccess } from '../access';
import { getCasino, updateCasino } from './api';
import { cleErreurCasino } from './errors';
import {
  LONGUEUR_MAX,
  validerCasino,
  versChampsCasino,
  versModifCasino,
  type ChampsCasino,
  type ErreursCasino,
} from './formulaire';
import styles from './Settings.module.css';

const VIDE: ChampsCasino = {nom: '', ville: '', adresse: ''};

// page Reglages d'un casino (OWNER ou ADMIN) : modifier le nom, la ville et l'adresse
export function CasinoSettingsPage() {
	const {t} = useTranslation();
	const {user, connect} = useSession();
	const {casinoId = ''} = useParams();

	const [champs, setChamps] = useState<ChampsCasino>(VIDE);
	const [charge, setCharge] = useState(false);
	const [erreurChargement, setErreurChargement] = useState(false);
	const [erreurs, setErreurs] = useState<ErreursCasino>({});
	const [erreurServeur, setErreurServeur] = useState<string | null>(null);
	const [envoi, setEnvoi] = useState(false);
	const [enregistre, setEnregistre] = useState(false);

	const autorise = user !== null && canManageCasino(getCasinoAccess(user, casinoId));

	useEffect(() => {
		if (!autorise)
			return;
		let annule = false;

		// charge le casino et remplit le formulaire
		async function charger() {
			setCharge(false);
			setErreurChargement(false);
			try {
				const casino = await getCasino(casinoId);
				if (!annule) {
					setChamps(versChampsCasino(casino));
					setCharge(true);
				}
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}
		charger();
		return () => {annule = true;};
	},
	[casinoId, autorise]);

	if (!user)
		return null;
	if (!autorise)
		return <p>{t('admin.accesRefuse')}</p>

	// change un champ du formulaire et cache le message enregistre
	function modifier(cle: keyof ChampsCasino, valeur: string) {
		setChamps((c) => ({...c, [cle]: valeur}));
		setEnregistre(false);
	}

	// traduit la cle d'erreur d'un champ (avec la longueur max)
	function message(cle?: string) {
		return cle ? t(cle, {max: LONGUEUR_MAX}) : undefined;
	}

	// recharge la session : le nouveau nom du casino s'affiche partout (menu, mes casinos)
	async function rafraichirSession() {
		try {
			await connect();
		}
		catch {
			//la session se recharge au prochain chargement du site
		}
	}

	// verifie les champs, enregistre le casino puis recharge la session
	async function envoyer(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurServeur(null);
		setEnregistre(false);

		const e = validerCasino(champs);
		setErreurs(e);
		if (Object.keys(e).length > 0)
			return;

		setEnvoi(true);
		try {
			const casino = await updateCasino(casinoId, versModifCasino(champs));
			setChamps(versChampsCasino(casino));
			setEnregistre(true);
			await rafraichirSession();
		}
		catch (err) {
			setErreurServeur(t(cleErreurCasino(err)));
		}
		finally {
			setEnvoi(false);
		}
	}

	return (
		<section className={styles.page}>
			<div className={styles.entete}>
				<h1 className="typo-titre-1">{t('admin.reglages')}</h1>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('admin.reglagesCasino.sousTitre')}</p>
			</div>

			{erreurChargement && (
				<Notification variante="erreur">{t('admin.reglagesCasino.erreurChargement')}</Notification>
			)}

			{charge && (
				<form className={styles.formulaire} onSubmit={envoyer} noValidate>
					<ChampSaisie
					libelle={t('admin.reglagesCasino.nom')}
					autoComplete="off"
					aide={t('admin.reglagesCasino.aide', {max: LONGUEUR_MAX})}
					value={champs.nom}
					onChange={(e) => modifier('nom', e.target.value)}
					erreur={message(erreurs.nom)}
					/>
					<ChampSaisie
					libelle={t('admin.reglagesCasino.ville')}
					autoComplete="off"
					aide={t('admin.reglagesCasino.aide', {max: LONGUEUR_MAX})}
					value={champs.ville}
					onChange={(e) => modifier('ville', e.target.value)}
					erreur={message(erreurs.ville)}
					/>
					<ChampSaisie
					libelle={t('admin.reglagesCasino.adresse')}
					autoComplete="off"
					aide={t('admin.reglagesCasino.aide', {max: LONGUEUR_MAX})}
					value={champs.adresse}
					onChange={(e) => modifier('adresse', e.target.value)}
					erreur={message(erreurs.adresse)}
					/>

					{erreurServeur && <Notification variante="erreur">{erreurServeur}</Notification>}
					{enregistre && <Notification>{t('admin.reglagesCasino.enregistre')}</Notification>}

					<Bouton type="submit" disabled={envoi} className={styles.bouton}>
						{envoi ? t('admin.reglagesCasino.enregistrement') : t('admin.reglagesCasino.enregistrer')}
					</Bouton>
				</form>
			)}
		</section>
	)
}
