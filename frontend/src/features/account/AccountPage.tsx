import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import type { MyPayment } from "@transcendence/shared";
import { Notification, Onglet } from "@/design-system";
import { NavigationCompte } from "@/design-system/composites/NavigationCompte";
import { CarteReservation } from "@/design-system/composites/CarteReservation";
import { useSession } from "@/lib/session/contexte";
import { formaterHeure, formaterJour, formaterPrix } from "@/lib/format";
import { getMyPayment } from "./api";
import { referenceReservation, trierReservations } from "./format";
import styles from './AccountPage.module.css';

type OngletCompte = 'aVenir' | 'passees';
type Reservations = { aVenir: MyPayment[]; passees: MyPayment[]};

export function AccountPage() {
	const { t} = useTranslation();
	const navigate = useNavigate();
	const { user, disconnect } = useSession();
	const [onglet, setOnglet] = useState<OngletCompte>('aVenir');
	const [reservations, setReservations] = useState<Reservations | null>(null);
	const [erreur, setErreur] = useState(false);

	useEffect(() => {
		getMyPayment()
			.then((liste) => setReservations(trierReservations(liste, new Date())))
			.catch(() => setErreur(true));
	}, []);

	if (!user)
		return null;

	async function deconnexion() {
		await disconnect();
		navigate('/login');
	}

	const liste = reservations === null ? [] : reservations[onglet];

	return (
		<div className={styles.page}>
			<aside className={styles.colonne}>
				<NavigationCompte
					nom={`${user.firstName} ${user.lastName}`}
					email={user.email}
					liens={[{ libelle: t('compte.menu.reservations'), icone: 'ticket', link: '/account' }]}
                    libelleDeconnexion={t('compte.menu.deconnexion')}
                    onDeconnexion={() => void deconnexion()}
				/>
			</aside>

			<section className={styles.contenu}>
				<h1 className="typo-titre-1">{t('compte.reservations.titre')}</h1>

				<div role="tablist" aria-label={t('compte.reservations.titre')} className={styles.onglets}>
					<Onglet actif={onglet === 'aVenir'} onClick={() => setOnglet('aVenir')}>
						{t('compte.reservations.aVenir')}
					</Onglet>
					<Onglet actif={onglet === 'passees'} onClick={() => setOnglet('passees')}>
						{t('compte.reservations.passees')}
					</Onglet>
				</div>

				{erreur && <Notification variante="erreur">{t('compte.reservations.erreur')}</Notification>}

				{reservations !== null && liste.length === 0 && (
					<p className={`${styles.secondaire} typo-texte-base`}>
						{t(`compte.reservations.vide.${onglet}`)}
					</p>
				)}

				<ul className={styles.liste}>
						{liste.map((p) => {
							const { reservation } = p;
							const arrivee = new Date(reservation.arrivalAt);
							return (
								<li key={p.id}>
									<CarteReservation
										casino={reservation.seat.table.casino.name}
										date={`${formaterJour(arrivee)} · ${formaterHeure(arrivee)}`}
										table={t('compte.reservations.place', {
											table: reservation.seat.table.name,
											place: reservation.seat.seatNumber,
										})}
										buyIn={t(p.status === 'REFUNDED' ? 'compte.reservations.rembourse' : 'compte.reservations.paye', {
											montant: formaterPrix(p.amount),
										})}
										reference={referenceReservation(reservation.id)}
										libelleQr={t('compte.reservations.qr')}
										status={onglet === 'aVenir' ? 'a-venir' : 'passee'}
										libelleAfficheQr={t('compte.reservations.afficherQr')}
										libelleAnnuler={t('compte.reservations.annuler')}
										// branchés à l'étape 3 (fenêtres QR et annulation)
										onAfficherQr={() => {}}
										onAnnuler={() => {}}
									/>
								</li>
							);
						})}
					</ul>
			</section>
		</div>
	)
}