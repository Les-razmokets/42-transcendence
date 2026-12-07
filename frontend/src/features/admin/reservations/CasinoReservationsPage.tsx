import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { FloorReservation, ReservationStatus } from '@transcendence/shared';
import { Badge, Bouton, ChampSaisie, Notification } from '@/design-system';
import { useCurrentUser } from '../useCurrentUser';
import { getReservations } from './api';
import { formaterHeure, jourCasino } from './dates';
import styles from './Reservations.module.css';

function variante(status: ReservationStatus): 'neutre' | 'info' | 'alerte' {
	if (status === 'CONFIRMED')
		return 'info';
	if (status === 'PENDING_PAYMENT')
		return 'alerte';
	return 'neutre';
}

export function CasinoReservationsPage() {
	const {t} = useTranslation();
	const user = useCurrentUser();
	const {casinoId = ''} = useParams();

	const [jour, setJour] = useState(() => jourCasino(new Date()));
	const [reservations, setReservations] = useState<FloorReservation[] | null>(null);
	const [erreurChargement, setErreurChargement] = useState(false);

	useEffect(() => {
		let annule = false;

		async function charger() {
			setReservations(null);
			setErreurChargement(false);
			try {
				const liste = await getReservations(casinoId, jour);
				if (!annule)
					setReservations(liste);
			}
			catch {
				if (!annule)
					setErreurChargement(true);
			}
		}
		charger();
		return () => {annule = true;};
	},
	[casinoId, jour]);

	if (!user)
		return null;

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
					onChange={(e) => {
						if (e.target.value)
							setJour(e.target.value);
					}}
				/>
				<Bouton
					variante="secondaire"
					onClick={() => setJour(jourCasino(new Date()))}
				>
					{t('admin.reservationsCasino.aujourdhui')}
				</Bouton>
			</div>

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
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
