import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MyPayment } from "@transcendence/shared";
import { Notification, Onglet } from "@/design-system";
import { CarteReservation } from "@/design-system/composites/CarteReservation";
import { formaterHeure, formaterJour, formaterPrix } from "@/lib/format";
import { useSession } from "@/lib/session/contexte";
import { peutReserver } from "@/lib/session/droit";
import { getMyPayment } from "../api";
import { useNavigate } from "react-router";
import { referenceReservation, trierReservations, type ResumeReservation, annulable, finAttente, infoTexte } from "../format";
import { FenetreQr } from "../fenetres/FenetreQr";
import { FenetreAnnulation } from "../fenetres/FenetreAnnulation";
import styles from './AccountPage.module.css';

type OngletCompte = 'aVenir' | 'passees';
type Reservations = { aVenir: MyPayment[]; passees: MyPayment[]; maintenant: Date};

export function AccountPage() {
	const { t } = useTranslation();
	const navigate = useNavigate();
	const [onglet, setOnglet] = useState<OngletCompte>('aVenir');
	const [reservations, setReservations] = useState<Reservations | null>(null);
	const [erreur, setErreur] = useState(false);
	const [version, setVersion] = useState(0);
	const [qr, setQr] = useState<ResumeReservation | null>(null);
	const [aAnnuler, setAAnnuler] = useState<ResumeReservation | null>(null);
	const [succes, setSucces] = useState<string | null>(null);
	// un ADMIN ne reserve pas : pas d'appel (403), liste vide
	const autorise = peutReserver(useSession().user);

	useEffect(() => {
		if (!autorise)
			return;
		let actif = true;
		getMyPayment()
			.then((liste) => {
				if (!actif)
					return;
				// une seul date pour le tri
				const maintenant = new Date();
				setReservations({...trierReservations(liste, maintenant), maintenant});
				setErreur(false);
			})
			.catch(() => {
				if (actif)
					setErreur(true);
			});
		return () => { actif = false; };
	}, [version, autorise]);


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

	const chargement = autorise && reservations === null && !erreur;
	const liste = reservations === null ? [] : reservations[onglet];
	const now = reservations?.maintenant ?? new Date(0);

	return (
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

			{(reservations !== null || !autorise) && liste.length === 0 && (
				<p className={`${styles.secondaire} typo-texte-base`}>
					{t(`compte.reservations.vide.${onglet}`)}
				</p>
			)}

			<ul className={styles.liste}>
				{liste.map((p) => {
					const resume = resumer(p);
					const enAttente = p.reservation.status === 'PENDING_PAYMENT';
					const { table } = p.reservation.seat;
					return (
						<li key={p.id}>
							<CarteReservation
								casino={resume.casino}
								date={resume.date}
								table={resume.place}
								buyIn={t(`compte.reservations.${infoTexte(p, now)}`, {
									montant: resume.montant,
									heure: formaterHeure(finAttente(p)),
								})}
								reference={resume.reference}
								libelleQr={t('compte.reservations.qr')}
								status={enAttente ? 'en-attente' : onglet === 'aVenir' ? 'a-venir' : 'passee'}
								libelleReprendre={t('compte.reservations.reprendre')}
								onReprendre={() => navigate(`/casinos/${table.casino.id}/tables/${table.id}`)}
								libelleAfficheQr={t('compte.reservations.afficherQr')}
								libelleAnnuler={t('compte.reservations.annuler')}
								onAfficherQr={() => setQr(resume)}
								onAnnuler={reservations !== null && annulable(p, reservations.maintenant) ? () => { setSucces(null); setAAnnuler(resume); } : undefined}
							/>
						</li>
					);
				})}
			</ul>

			{qr !== null && <FenetreQr reservation={qr} onFermer={() => setQr(null)} />}
			{aAnnuler !== null && (
				<FenetreAnnulation
					key={aAnnuler.id}
					reservation={aAnnuler}
					onFermer={() => setAAnnuler(null)}
					onAnnulee={annulee}
				/>
			)}
		</section>
	);
}