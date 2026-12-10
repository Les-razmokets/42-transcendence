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
import { referenceReservation, trierReservations, type ResumeReservation } from "./format";
import { FenetreQr } from "./FenetreQr";
import { FenetreAnnulation } from "./FenetreAnnulation";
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
	const [version, setVersion] = useState(0);
	const [qr, setQr] = useState<ResumeReservation | null>(null);
	const [aAnnuler, setAAnnuler] = useState<ResumeReservation | null>(null);
	const [succes, setSucces] = useState<string | null>(null);

	useEffect(() => {
		let actif = true;
		getMyPayment()
			.then((liste) => {
				if (!actif)
					return;
				setReservations(trierReservations(liste, new Date()));
				setErreur(false);
			})
			.catch(() => {
				if (actif)
					setErreur(true);
			});
		return () => { actif = false; };
	}, [version]);

	if (!user)
		return null;

	async function deconnexion() {
		await disconnect();
		navigate('/login');
	}

	function resumer(p: MyPayment): ResumeReservation {
		const { reservation } = p;
		const arrivee = new Date(reservation.arrivalAt);
		return {
			id: reservation.id,
			casino: reservation.seat.table.casino.name,
			date: `${formaterJour(arrivee)} · ${formaterHeure(arrivee)}`,
			place: t('compte.reservations.place', {
				table: reservation.seat.table.name,
				place: reservation.seat.seatNumber,
			}),
			reference: referenceReservation(reservation.id),
			montant: formaterPrix(p.amount),
		};
	}

	function annulee() {
		if (aAnnuler !== null)
			setSucces(t('compte.annulation.succes', { montant: aAnnuler.montant }));
		setAAnnuler(null);
		setVersion((v) => v + 1);
	}

	const chargement = reservations === null && !erreur;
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

				{succes && <Notification>{succes}</Notification>}
				{erreur && <Notification variante="erreur">{t('compte.reservations.erreur')}</Notification>}

				{chargement && (
					<p className={`${styles.secondaire} typo-texte-base`}>{t('compte.reservations.chargement')}</p>
				)}

				{reservations !== null && liste.length === 0 && (
					<p className={`${styles.secondaire} typo-texte-base`}>
						{t(`compte.reservations.vide.${onglet}`)}
					</p>
				)}

				<ul className={styles.liste}>
					{liste.map((p) => {
						const resume = resumer(p);
						return (
							<li key={p.id}>
								<CarteReservation
									casino={resume.casino}
									date={resume.date}
									table={resume.place}
									buyIn={t(p.status === 'REFUNDED' ? 'compte.reservations.rembourse' : 'compte.reservations.paye', {
										montant: resume.montant,
									})}
									reference={resume.reference}
									libelleQr={t('compte.reservations.qr')}
									status={onglet === 'aVenir' ? 'a-venir' : 'passee'}
									libelleAfficheQr={t('compte.reservations.afficherQr')}
									libelleAnnuler={t('compte.reservations.annuler')}
									onAfficherQr={() => setQr(resume)}
									onAnnuler={() => { setSucces(null); setAAnnuler(resume); }}
								/>
							</li>
						);
					})}
				</ul>
			</section>

			{qr !== null && <FenetreQr reservation={qr} onFermer={() => setQr(null)} />}
			{aAnnuler !== null && (
				<FenetreAnnulation
					key={aAnnuler.id}
					reservation={aAnnuler}
					onFermer={() => setAAnnuler(null)}
					onAnnulee={annulee}
				/>
			)}
		</div>
	)
}