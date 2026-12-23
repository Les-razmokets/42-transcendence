import { useEffect, useState, type SubmitEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { type Table, WS_EVENTS, type TableRemovedPayload } from '@transcendence/shared';
import { Badge, Bouton, ChampSaisie, Notification } from '@/design-system';
import { ApiError } from '@/lib/api';
import { socket } from '@/lib/socket';
import { formaterJeu, formaterFrancs } from '@/lib/format';
import { useCurrentUser } from '../useCurrentUser';
import { canManageCasino, getCasinoAccess } from '../access';
import { deleteTable, getTable, updateSeat, updateTable, updateTableState } from './api';
import { cleErreurTable, type ActionTable } from './errors';
import { enCentimes, versChamps } from './formulaire';
import { FormulaireTable } from './FormulaireTable';
import { PlacesTable, type Place } from './PlacesTable';
import { ModaleConfirmation } from '../ModaleConfirmation';
import styles from './Tables.module.css';
import { roomStaff } from '../useStaffRoom';

// page d'une table : etat, places, argent sur la table, modification et suppression, en temps reel
export function CasinoSingleTablePage() {
	const {t} = useTranslation();
	const navigate = useNavigate();
	const user = useCurrentUser();
	const {casinoId = '', tableId = ''} = useParams();

	const [table, setTable] = useState<Table | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [occupe, setOccupe] = useState(false);
	const [placeEnCours, setPlaceEnCours] = useState<number | null>(null);

	const [argent, setArgent] = useState('');
	const [erreurArgent, setErreurArgent] = useState<string | null>(null);
	const [envoiArgent, setEnvoiArgent] = useState(false);
	const [argentEnregistre, setArgentEnregistre] = useState(false);

	const [formulaireOuvert, setFormulaireOuvert] = useState(false);
	const [confirmation, setConfirmation] = useState(false);
	const [supprimee, setSupprimee] = useState(false);

	const argentServeur = table?.moneyOnTable;
	const [argentVu, setArgentVu] = useState(argentServeur);

	useEffect(() => {
		let annule = false;

		// charge la table a l'ouverture (ou quand on change de table)
		async function charger() {
			setTable(null);
			setErreurChargement(false);
			setSupprimee(false);
			try {
				const donnees = await getTable(casinoId, tableId);
				if (!annule){
					setTable(donnees);
					setArgent(formaterFrancs(donnees.moneyOnTable));
				}
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		charger();
		return () => {annule = true;};
	}, [casinoId, tableId]);

	if (argentServeur !== argentVu) {
		setArgentVu(argentServeur);
		if (argentServeur !== undefined)
			setArgent(formaterFrancs(argentServeur));
	}

	useEffect(() => {
		let annule = false;

		// nouvel etat recu en temps reel : on le prend si c'est cette table
		function miseAJour(nouvelle: Table) {
			if (nouvelle.id !== tableId)
				return;
			setTable(nouvelle);
			setErreurChargement(false);
		}

		// la table a ete supprimee (par quelqu'un d'autre) : on affiche le message
		function suppression({tableId: id}: TableRemovedPayload) {
			if (id !== tableId)
				return;
			setTable(null);
			setSupprimee(true);
		}

		// recharge la table apres un changement de jour ou une salle (re)jointe ; 404 = supprimee
		async function rattraper() {
			try {
				const donnees = await getTable(casinoId, tableId);
				if (!annule) {
					setTable(donnees);
					setErreurChargement(false);
				}
			}
			catch (err) {
				if (annule)
					return;
				if (err instanceof ApiError && err.status === 404) {
					setTable(null);
					setSupprimee(true);
				}
				else
					setErreurChargement(true);
			}
		}

		socket.on(WS_EVENTS.TABLE_STATE, miseAJour);
		socket.on(WS_EVENTS.TABLE_REMOVED, suppression);
		socket.on(WS_EVENTS.CASINO_DAY_RESET, rattraper);
		roomStaff.addEventListener('rejointe', rattraper);

		return () => {
			annule = true;
			socket.off(WS_EVENTS.TABLE_STATE, miseAJour);
			socket.off(WS_EVENTS.TABLE_REMOVED, suppression);
			socket.off(WS_EVENTS.CASINO_DAY_RESET, rattraper);
			roomStaff.removeEventListener('rejointe', rattraper);
		};
	}, [casinoId, tableId]);

	if (!user)
		return null;

	const access = getCasinoAccess(user, casinoId);
	const lienRetour = `/admin/casinos/${casinoId}`;

	// recharge la table apres une erreur ; 404 = elle n'existe plus
	async function recharger() {
		try {
			const donnees = await getTable(casinoId, tableId);
			setTable(donnees);
			setArgent(formaterFrancs(donnees.moneyOnTable));
		}
		catch (err) {
			if (err instanceof ApiError && err.status === 404) {
				setTable(null);
				setErreurChargement(true);
			}
		}
	}

	// affiche l'erreur de l'action ; 404 ou 409 = la table a change, on recharge
	async function echec(err: unknown, action: ActionTable) {
		setErreurAction(t(cleErreurTable(err, action)));
		if (err instanceof ApiError && (err.status === 404 || err.status === 409))
			await recharger();
	}

	// ouvre la table ou la met en pause
	async function basculerEtat() {
		if (!table)
			return;
		setErreurAction(null);
		setOccupe(true);
		try {
			setTable(await updateTableState(casinoId, tableId, {
				status: table.status === 'OPEN' ? 'PAUSED' : 'OPEN',
			}));
		}
		catch (err) {
			await echec(err, 'etat');
		}
		finally {
			setOccupe(false);
		}
	}

	// place libre -> occupee, ou l'inverse
	async function basculerPlace(place: Place) {
		setErreurAction(null);
		setPlaceEnCours(place.seatNumber);
		try {
			setTable(await updateSeat(
				casinoId,
				tableId,
				place.seatNumber,
				place.status === 'FREE' ? 'OCCUPIED' : 'FREE',
			));
		}
		catch(err) {
			await echec(err, 'place');
		}
		finally {
			setPlaceEnCours(null);
		}
	}

	// verifie le montant (francs -> centimes) puis l'enregistre
	async function enregistrerArgent(ev: SubmitEvent<HTMLFormElement>) {
		ev.preventDefault();
		setErreurAction(null);
		setErreurArgent(null);
		setArgentEnregistre(false);

		const centimes = enCentimes(argent);
		if (centimes === null) {
			setErreurArgent(t('admin.pageTable.erreurArgent'));
			return;
		}

		setEnvoiArgent(true);
		try {
			const donnees = await updateTableState(casinoId, tableId, {moneyOnTable: centimes});
			setTable(donnees);
			setArgent(formaterFrancs(donnees.moneyOnTable));
			setArgentEnregistre(true);
		}
		catch(err) {
			await echec(err, 'etat');
		}
		finally {
			setEnvoiArgent(false);
		}
	}

	// supprime la table et revient a la liste (aussi si elle n'existait deja plus)
	async function supprimer() {
		setConfirmation(false);
		setErreurAction(null);

		setOccupe(true);
		try {
			await deleteTable(casinoId, tableId);
			navigate(lienRetour, {replace: true});
		}
		catch (err) {
			if (err instanceof ApiError && err.status === 404)
				navigate(lienRetour, {replace: true});
			else
				await echec(err, 'suppression');
		}
		finally {
			setOccupe(false);
		}
	}

	const ouverte = table?.status === 'OPEN';

	return (
		<section className={styles.page}>
			<Link to={lienRetour} className={styles.retour}>
				{t('admin.pageTable.retour')}
			</Link>

			{erreurChargement && (
				<Notification variante="erreur">{t('admin.pageTable.erreurChargement')}</Notification>
			)}

			{supprimee && (
				<Notification variante="erreur">{t('admin.pageTable.supprimee')}</Notification>
			)}

			{table && (
				<>
					<div className={styles.haut}>
						<div className={styles.titre}>
							<h1 className="typo-titre-1">{table.name}</h1>
							<span className={`${styles.secondaire} typo-texte-petit`}>{formaterJeu(table)}</span>
						</div>
						<div className={styles.actions}>
							<Badge variante={ouverte ? 'info' : 'alerte'}>
								{ouverte ? t('admin.ecranTables.ouverte') : t('admin.ecranTables.enPause')}
							</Badge>
							<Bouton type="button" variante="secondaire" disabled={occupe} onClick={basculerEtat}>
								{ouverte ? t('admin.ecranTables.mettreEnPause') : t('admin.ecranTables.ouvrir')}
							</Bouton>
						</div>
					</div>

					{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}

					<section className={styles.bloc}>
						<h2 className="typo-titre-3">{t('admin.pageTable.places')}</h2>
						<PlacesTable
							places={table.seats}
							tableEnPause={!ouverte}
							enCours={placeEnCours}
							onBasculer={basculerPlace}
						/>
					</section>

					<form className={styles.formulaireArgent} onSubmit={enregistrerArgent} noValidate>
						<ChampSaisie
							libelle={t('admin.pageTable.argent')}
							inputMode="decimal"
							autoComplete="off"
							value={argent}
							onChange={(e) => {
								setArgent(e.target.value);
								setArgentEnregistre(false);
							}}
							erreur={erreurArgent ?? undefined}
						/>
						<Bouton type="submit" disabled={envoiArgent}>
							{envoiArgent ? t('admin.pageTable.enregistrement') : t('admin.pageTable.enregistrer')}
						</Bouton>
					</form>
					{argentEnregistre && <Notification>{t('admin.pageTable.argentEnregistre')}</Notification>}

					{canManageCasino(access) && (
					<section className={styles.bloc}>
						<h2 className="typo-titre-3">{t('admin.pageTable.configuration')}</h2>
						<div className={styles.actions}>
							<Bouton
								type="button"
								variante="secondaire"
								disabled={occupe}
								onClick={() => setFormulaireOuvert(true)}
							>
								{t('admin.pageTable.modifier')}
							</Bouton>
							<Bouton
								type="button"
								variante="accent"
								disabled={occupe}
								onClick={() => setConfirmation(true)}
							>
								{t('admin.pageTable.supprimer')}
							</Bouton>
						</div>
					</section>
				)}

				{canManageCasino(access) && formulaireOuvert && (
					<FormulaireTable
						titre={t('admin.pageTable.titreModification')}
						libelleValider={t('admin.pageTable.enregistrer')}
						libelleEnCours={t('admin.pageTable.enregistrement')}
						initial={versChamps(table)}
						action="modification"
						onClose={() => setFormulaireOuvert(false)}
						onValider={async (config) => {
							setErreurAction(null);
							setTable(await updateTable(casinoId, tableId, config));
						}}
					/>
				)}
				{canManageCasino(access) && confirmation && (
					<ModaleConfirmation
						titre={t('admin.pageTable.titreSuppression')}
						message={t('admin.pageTable.confirmerSuppression', {nom: table.name})}
						libelleConfirmer={t('admin.pageTable.confirmerSupprimer')}
						libelleAnnuler={t('admin.ecranTables.annuler')}
						onConfirmer={supprimer}
						onAnnuler={() => setConfirmation(false)}
					/>
				)}
				</>
			)}
		</section>
	);
}

