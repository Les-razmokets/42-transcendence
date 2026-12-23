import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { WS_EVENTS, type FloorReservation, type ReservationStatus, type Table } from '@transcendence/shared';
import { Badge, Bouton, ChampSaisie, Notification } from '@/design-system';
import { useCurrentUser } from '../useCurrentUser';
import { socket } from '@/lib/socket';
import { changerReservation, getReservations, type ActionReservation } from './api';
import { arriveePassee, formaterHeure, jourCasino } from './dates';
import { cleErreurReservation } from './errors';
import styles from './Reservations.module.css';
import { ModaleConfirmation } from '../ModaleConfirmation';
import { roomStaff } from '../useStaffRoom';

// couleur du badge selon le statut : confirmee = info, en attente de paiement = alerte, sinon neutre
function variante(status: ReservationStatus): 'neutre' | 'info' | 'alerte' {
	if (status === 'CONFIRMED')
		return 'info';
	if (status === 'PENDING_PAYMENT')
		return 'alerte';
	return 'neutre';
}

// page Reservations d'un casino : reservations du jour choisi, avec installer / depart / absent
export function CasinoReservationsPage() {
	const {t} = useTranslation();
	const user = useCurrentUser();
	const {casinoId = ''} = useParams();

	const [jour, setJour] = useState(() => jourCasino(new Date()));
	const [reservations, setReservations] = useState<FloorReservation[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	const [maintenant, setMaintenant] = useState(() => new Date());
	const [erreurAction, setErreurAction] = useState<string | null>(null);
	const [occupe, setOccupe] = useState(false);
	const [aMarquerAbsent, setAMarquerAbsent] = useState<FloorReservation | null>(null);

	useEffect(() => {
		let annule = false;

		// charge les reservations du jour choisi (vide la liste avant)
		async function charger() {
			setReservations(null);
			setErreurAction(null);
			setErreurChargement(false);
			try {
				const liste = await getReservations(casinoId, jour);
				if (!annule) {
					setReservations(liste);
					setMaintenant(new Date());
				}
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		// recharge sans vider la liste (minuteur, temps reel, salle rejointe)
		async function rafraichir() {
			setMaintenant(new Date());
			try {
				const liste = await getReservations(casinoId, jour);
				if (!annule) {
					setReservations(liste);
					setErreurChargement(false);
				}
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}

		let regroup: ReturnType<typeof setTimeout> | undefined;
		// une table du casino a change : un seul rechargement 2 s apres, meme s'il y en a plusieurs
		function tableChangee(table: Table) {
			if (table.casinoId !== casinoId || regroup !== undefined)
				return;
			regroup = setTimeout(() => {
				regroup = undefined;
				rafraichir();
			}, 2000);
		}

		charger();
		const minuteur = setInterval(rafraichir, 60 * 1000);
		socket.on(WS_EVENTS.TABLE_STATE, tableChangee);
		socket.on(WS_EVENTS.CASINO_DAY_RESET, rafraichir);
		roomStaff.addEventListener('rejointe', rafraichir);

		return () => {
			annule = true;
			clearInterval(minuteur);
			clearTimeout(regroup);
			socket.off(WS_EVENTS.TABLE_STATE, tableChangee);
			socket.off(WS_EVENTS.CASINO_DAY_RESET, rafraichir);
			roomStaff.removeEventListener('rejointe', rafraichir);
		};
	},[casinoId, jour]);

	if (!user)
		return null;

	const estAujourdhui = jour === jourCasino(maintenant);

	// recharge la liste apres une action
	async function recharger() {
		try {
			setReservations(await getReservations(casinoId, jour));
			setErreurChargement(false);
		}
		catch {
			setErreurChargement(true);
		}
	}

	// envoie l'action sur la reservation puis recharge la liste, meme en cas d'erreur
	async function agir(r: FloorReservation, action: ActionReservation) {
		setAMarquerAbsent(null);
		setErreurAction(null);
		setOccupe(true);
		try {
			await changerReservation(casinoId, r.id, action);
		}
		catch (err) {
			setErreurAction(t(cleErreurReservation(err, action)));
		}
		await recharger();
		setOccupe(false);
	}

	return (
		<section className={styles.page}>
			<div className={styles.entete}>
				<h1 className="typo-titre-1">{t('admin.reservations')}</h1>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('admin.reservationsCasino.sousTitre')}</p>
			</div>

			<div className={styles.filtres}>
				<ChampSaisie
					type="date"
					libelle={t('admin.reservationsCasino.jour')}
					value={jour}
					disabled={occupe}
					onChange={(e) => {
						if (e.target.value)
							setJour(e.target.value);
					}}
				/>
				<Bouton
					variante="secondaire"
					disabled={occupe}
					onClick={() => setJour(jourCasino(new Date()))}
				>
					{t('admin.reservationsCasino.aujourdhui')}
				</Bouton>
			</div>

			{erreurAction && <Notification variante="erreur">{erreurAction}</Notification>}
			{erreurChargement && (
				<Notification variante="erreur">{t('admin.reservationsCasino.erreurChargement')}</Notification>
			)}

			{reservations?.length === 0 && (
				<p className="typo-texte-base">{t('admin.reservationsCasino.aucune')}</p>
			)}

			{reservations && reservations.length > 0 && (
				<ul className={styles.liste}>
					{reservations.map((r) => (
						<li key={r.id} className={styles.ligne}>
							<span className={`${styles.heure} typo-titre-3`}>{formaterHeure(r.arrivalAt)}</span>
							<div className={styles.info}>
								<span className="typo-texte-fort">{r.user.pseudo}</span>
								<span className={`${styles.secondaire} typo-texte-petit`}>
									{t('admin.reservationsCasino.place', { table: r.seat.table.name, numero: r.seat.seatNumber })}
								</span>
							</div>
							<Badge variante={variante(r.status)}>
								{t(`admin.reservationsCasino.statut.${r.status}`)}
							</Badge>

							<div className={styles.actions}>
								{r.status === 'CONFIRMED' && estAujourdhui && (
									<Bouton
										disabled={occupe}
										aria-label={t('admin.reservationsCasino.installerQui', {pseudo: r.user.pseudo})}
										onClick={() => agir(r, 'seat')}
									>
										{t('admin.reservationsCasino.installer')}
									</Bouton>
									)}
									{r.status === 'CONFIRMED' && arriveePassee(r.arrivalAt, maintenant) && (
										<Bouton
											variante="secondaire"
											disabled={occupe}
											aria-label={t('admin.reservationsCasino.absentQui', {pseudo: r.user.pseudo})}
											onClick={() => setAMarquerAbsent(r)}
										>
											{t('admin.reservationsCasino.absent')}
										</Bouton>
									)}
									{r.status === 'SEATED' && (
										<Bouton
											variante="secondaire"
											disabled={occupe}
											aria-label={t('admin.reservationsCasino.departQui', {pseudo: r.user.pseudo})}
											onClick={() => agir(r, 'leave')}
										>
											{t('admin.reservationsCasino.depart')}
										</Bouton>
									)}
							</div>
						</li>
					))}
				</ul>
			)}

			{aMarquerAbsent && (
				<ModaleConfirmation
					titre={t('admin.reservationsCasino.titreAbsent')}
					message={t('admin.reservationsCasino.confirmerAbsent', {pseudo: aMarquerAbsent.user.pseudo})}
					libelleConfirmer={t('admin.reservationsCasino.absent')}
					libelleAnnuler={t('admin.reservationsCasino.annuler')}
					onConfirmer={() => agir(aMarquerAbsent, 'no-show')}
					onAnnuler={() => setAMarquerAbsent(null)}
				/>
			)}
		</section>
	);
}
