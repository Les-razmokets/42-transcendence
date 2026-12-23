import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { WS_EVENTS, type Table, type TableRemovedPayload } from '@transcendence/shared';
import { Bouton, Notification } from '@/design-system';
import { ApiError } from '@/lib/api';
import { socket } from '@/lib/socket';
import { formaterPrix } from '@/lib/format';
import { useCurrentUser } from '../useCurrentUser';
import { canManageCasino, getCasinoAccess } from '../access';
import { getTables, updateTableState, createTable } from './api';
import { cleErreurTable } from './errors';
import { CarteTableAdmin } from './CarteTableAdmin';
import { FormulaireTable } from './FormulaireTable';
import { TABLE_VIDE } from './formulaire';
import { roomStaff } from '../useStaffRoom';
import styles from './Tables.module.css';

// Ajoute la table ou remplace celle de même id : le créateur la reçoit deux fois
// (réponse HTTP + table:state), dans un ordre qui n'est pas garanti.
function fusionner(liste: Table[], table: Table): Table[] {
	if (liste.some((x) => x.id === table.id))
		return liste.map((x) => (x.id === table.id ? table : x));
	return [...liste, table].sort((a, b) => a.name.localeCompare(b.name));
}

// page Tables d'un casino : liste en temps reel, ouvrir / pause et creation d'une table
export function CasinoTablesPage() {
	const {t} = useTranslation();
	const user = useCurrentUser();
	const {casinoId = ''} = useParams();

	const [tables, setTables] = useState<Table[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [enCours, setEnCours] = useState<string | null>(null);

	const [formulaireOuvert, setFormulaireOuvert] = useState(false);

	useEffect(() => {
		let annule = false;

		// charge les tables du casino
		async function charger() {
			setTables(null);
			setErreurChargement(false);
			try {
				const liste = await getTables(casinoId);
				if (!annule)
					setTables(liste);
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}
		charger();
		return () => {annule = true;};
	}, [casinoId]);

	useEffect(() => {
		let annule = false;

		// nouvel etat d'une table recu en temps reel : on le met dans la liste
		function miseAJour(table: Table) {
			if (table.casinoId !== casinoId)
				return;
			setTables((liste) => (liste ? fusionner(liste, table) : liste));
		}

		// une table a ete supprimee : on la retire de la liste
		function suppression({tableId}: TableRemovedPayload) {
			setTables((liste) => liste?.filter((x) => x.id !== tableId) ?? null);
		}

		// recharge tout apres un changement de jour ou une salle (re)jointe
		async function rattraper() {
			try {
				const liste = await getTables(casinoId);
				if (!annule) {
					setTables(liste);
					setErreurChargement(false);
				}
			}
			catch {
				if (!annule)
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
	}, [casinoId]);

	if (!user)
		return null;

	const access = getCasinoAccess(user, casinoId);

	// recharge la liste apres une erreur
	async function recharger() {
		try {
			setTables(await getTables(casinoId));
			setErreurChargement(false);
		}
		catch {
			// garde l'ancienne liste
			setErreurChargement(true);
		}
	}

	// ouvre la table ou la met en pause ; 404 ou 409 = la liste a change, on recharge
	async function basculer(table: Table) {
		setErreurAction(null);
		setEnCours(table.id);
		try {
			const modifiee = await updateTableState(casinoId, table.id, {
				status: table.status === 'OPEN' ? 'PAUSED' : 'OPEN',
			});
			setTables((liste) => liste?.map((x) => (x.id === modifiee.id ? modifiee : x)) ?? null);
		}
		catch (err) {
			setErreurAction(t(cleErreurTable(err, 'etat')));
			if (err instanceof ApiError && (err.status === 404 || err.status === 409))
				await recharger();
		}
		finally{
			setEnCours(null);
		}
	}

	// ajoute la table creee a la liste
	function ajouterTable(table: Table) {
		setTables((liste) => fusionner(liste ?? [], table));
	}

	const ouvertes = tables?.filter((x) => x.status === 'OPEN') ?? [];
	const totalPlaces = ouvertes.reduce((somme, x) => somme + x.seats.length, 0);
	const placesLibres = ouvertes.reduce(
		(somme, x) => somme + x.seats.filter((s) => s.status === 'FREE').length,
		0,
	);
	const argent = ouvertes.reduce((somme, x) => somme + x.moneyOnTable, 0);

	return (
		<section className={styles.page}>
			<div className={styles.haut}>
				<h1 className="typo-titre-1">{t('admin.tables')}</h1>
				{canManageCasino(access) && (
					<Bouton type="button" onClick={() => setFormulaireOuvert(true)}>
						{t('admin.ecranTables.nouvelleTable')}
					</Bouton>
				)}
			</div>

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}

			{erreurChargement && (
				<Notification variante="erreur">{t('admin.ecranTables.erreurChargement')}</Notification>
			)}

			{tables?.length === 0 && (
				<p className="typo-texte-base">{t('admin.ecranTables.aucune')}</p>
			)}

			{tables && tables.length > 0 && (
				<>
					<dl className={styles.resume}>
						<div className={styles.chiffre}>
							<dt className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranTables.resumeOuvertes')}</dt>
							<dd className="typo-titre-2">{ouvertes.length} / {tables.length}</dd>
						</div>
						<div className={styles.chiffre}>
							<dt className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranTables.resumePlaces')}</dt>
							<dd className="typo-titre-2">{placesLibres} / {totalPlaces}</dd>
						</div>
						<div className={styles.chiffre}>
							<dt className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranTables.resumeArgent')}</dt>
							<dd className="typo-titre-2">{formaterPrix(argent)}</dd>
						</div>
					</dl>

					<ul className={styles.grille}>
						{tables.map((table) => (
							<li key={table.id}>
								<CarteTableAdmin
									table={table}
									lienGerer={`/admin/casinos/${casinoId}/tables/${table.id}`}
									enCours={enCours === table.id}
									onBasculer={basculer}
								/>
							</li>
						))}
					</ul>
				</>
			)}

			{canManageCasino(access) && formulaireOuvert && (
				<FormulaireTable
					titre={t('admin.ecranTables.titreFormulaire')}
					libelleValider={t('admin.ecranTables.creer')}
					libelleEnCours={t('admin.ecranTables.creation')}
					initial={TABLE_VIDE}
					action="creation"
					onClose={() => setFormulaireOuvert(false)}
					onValider={async (config) => {
						const table = await createTable(casinoId, config);
						ajouterTable(table);
					}}
				/>
			)}
		</section>
	);
}
