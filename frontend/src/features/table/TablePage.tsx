import { useState } from 'react';
import { useLoaderData, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { EnTeteTable } from '@/design-system/composites/EnTete';
import { useSession } from '@/lib/session/contexte';
import { SceneTable } from '@/three';
import { formaterJeu, formaterHeure } from '@/lib/format';
import { buyInLimits } from '@transcendence/shared';
import { placesTable } from './format';
import { createPayment, createReservation } from './api';
import { LegendePlaces } from './LegendePlaces';
import { BuyIn } from './BuyIn';
import { PayementModal } from './PayementModal';
import { useTableEnDirect } from './useTableEnDirect';
import type { loadTable } from './loader';
import styles from './TablePage.module.css';
import { ApiError } from '@/lib/api';

type Etape = 'choix' | 'descente' | 'assis';

type Paiement = {
    reservationId: string;
    clientSecret:  string;
    seatId: string;
    place: number;
    arrivee: number;
    expiresAt: number;
};

export function TablePage() {
    const donnees = useLoaderData<typeof loadTable>();
    const { user } = useSession();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [choisie, setChoisie] = useState<number | null>(null);
    const [etape, setEtape] = useState<Etape>('choix');
    const [assise, setAssise] = useState(false);
	const [buyIn, setBuyIn] = useState<number | null>(null);
    const [arrivee, setArrivee] = useState<Date | null>(null);
    const [paiement, setPaiement] = useState<Paiement | null>(null);
    const [ouverte, setOuverte] = useState(false);
    const [envoi, setEnvoi] = useState(false);
    const [erreur, setErreur] = useState<string | null>(null);
	const [placePerdue, setPlacePerdue] = useState(false);

	const {casinoId = '', tableId = ''} = useParams();
	const direct = useTableEnDirect(casinoId, tableId, donnees?.table ?? null);

    if (!user)
        return null;
    if (!donnees)
        return <Notification variante="erreur">{t('table.erreurChargement')}</Notification>;

    const { casino } = donnees;
    const table = direct.table ?? donnees.table;

	if (direct.supprimee) {
		return (
			<div className={styles.page}>
				<Notification variante="erreur">{t('table.direct.supprimee')}</Notification>
				<Bouton onClick={() => navigate('/', {viewTransition: true})}>{t('table.retour')}</Bouton>
			</div>
		);
	}

	const libres = table.seats.filter((s) => s.status === 'FREE').length;
	const enPause = table.status !== 'OPEN';

	const placeChoisie = choisie === null ? undefined : table.seats.find((s) => s.seatNumber === choisie + 1);
	if (choisie !== null && !ouverte && (enPause || placeChoisie?.status !== 'FREE')) {
		setChoisie(null);
		setPlacePerdue(!enPause);
		if (assise) {
			setAssise(false);
			setEtape('descente');
		}
	}

	function choisir(index: number) {
		setChoisie(index);
		setPlacePerdue(false);
	}

    function confirmer() {
        setAssise(true);
        setEtape('descente');
    }

    function retour() {
        if (assise) {
            setAssise(false);
            setEtape('descente');
        } else {
            navigate('/', { viewTransition: true });
        }
    }

    function messageErreur(e: unknown): string {
        if (e instanceof ApiError && e.status === 409)
            return t('table.paiement.erreurConflit');
        if (e instanceof ApiError && e.status === 400)
            return t('table.paiement.erreurDemande');
        return t('table.paiement.erreur');
    }

    async function continuer(montant: number, arrival: Date) {
        if (choisie === null || envoi)
            return;
        const seat = table.seats.find((s) => s.seatNumber === choisie + 1);
        if (!seat)
            return;
        const enCours = paiement !== null && Date.now() < paiement.expiresAt ? paiement : null;
        const same = enCours !== null && enCours.seatId === seat.id && enCours.arrivee === arrival.getTime();

        if (enCours !== null && !same) {
            setErreur(t('table.paiement.erreurEnAttente', {
                place: enCours.place,
                heure: formaterHeure(new Date(enCours.arrivee)),
                fin: formaterHeure(new Date(enCours.expiresAt)),
            }));
            return;
        }

        setErreur(null);
        setEnvoi(true);
        try {
            const reservationId = same ? enCours.reservationId : (await createReservation(seat.id, arrival)).id;
            const { clientSecret, expiresAt } = await createPayment(reservationId, montant);
            setBuyIn(montant);
            setArrivee(arrival);
            setPaiement({
                reservationId,
                clientSecret,
                seatId: seat.id,
                place: seat.seatNumber,
                arrivee: arrival.getTime(),
                expiresAt: new Date(expiresAt).getTime(),
            });
            setOuverte(true);
        } catch (e) {
            if (same && e instanceof ApiError && e.status === 409)
                setPaiement(null);
            setErreur(messageErreur(e));
        } finally {
            setEnvoi(false);
        }
    }

	function paye() {
        if (paiement === null || buyIn === null || choisie === null)
            return;
        navigate(`/reservations/${paiement.reservationId}`, {
            state: {
                casino: casino.name,
                place: t('table.paiement.valeurPlace', { table: table.name, place: choisie + 1}),
                game: formaterJeu(table),
                amount: buyIn,
                arrivalAt: arrivee?.toISOString(),
            },
        })
    }

    const titre = etape === 'assis' && choisie !== null
        ? t('table.titrePlace', { place: choisie + 1, table: table.name })
        : casino.name;
    const details = etape === 'assis'
        ? `${casino.name} · ${formaterJeu(table)}`
        : `${table.name} · ${formaterJeu(table)}`;

    return (
        <div className={`${styles.page} ${assise ? styles.pageAssise : ''}`}>
            <EnTeteTable
                userName={`${user.firstName} ${user.lastName}`}
                libelleAccount={t('entete.monCompte')}
                titre={titre}
                details={details}
                libelleReturn={assise ? t('table.seLever') : t('table.retour')}
                onRetour={retour}
            />
            <main className={styles.contenu}>
				{direct.erreur && (
					<Notification variante="erreur">
						{t('table.direct.indisponible')} {t(`ws.erreurs.${direct.erreur}`)}
					</Notification>
				)}
                <div className={styles.scene} style={{ viewTransitionName: `table-${table.id}` }}>
                    <SceneTable
                        places={placesTable(table, choisie)}
                        onChoisir={enPause ? undefined : choisir}
                        placeAssise={assise ? choisie : null}
                        onAssis={() => setEtape('assis')}
                        onDebout={() => setEtape('choix')}
                    />
                </div>

                {etape === 'choix' && (
                    <>
						{enPause && <Notification variante="erreur">{t('table.direct.enPause')}</Notification>}
						{placePerdue && <Notification variante="erreur">{t('table.direct.placePrise')}</Notification>}
						{!enPause && (
                        	<p className={`${styles.consigne} typo-surtitre`}>
                        	    {t('table.choisisTaPlace', { count: libres })}
                        	</p>
						)}
                        <div className={styles.bas}>
                            {choisie !== null && (
                                <Bouton onClick={confirmer}>
                                    {t('table.confirmer', { place: choisie + 1 })}
                                </Bouton>
                            )}
                            <LegendePlaces />
                        </div>
                    </>
                )}

				{etape === 'assis' && (
                    <>
                    {erreur && <Notification variante='erreur'>{erreur}</Notification>}
                    <BuyIn
						details={details}
						{...buyInLimits(table.bigBlind * 100)}
                        onContinue={(montant, arrival) => void continuer(montant, arrival)}
					/>
                    </>
				)}
				{ouverte && paiement !== null && buyIn !== null && choisie !== null && (
                    <PayementModal
                        key={paiement.clientSecret}
                        clientSecret={paiement.clientSecret}
                        returnUrl={`${window.location.origin}/reservations/${paiement.reservationId}`}
                        casino={casino.name}
                        place={t('table.paiement.valeurPlace', {table: table.name, place: choisie + 1})}
                        game={formaterJeu(table)}
                        amount={buyIn}
                        expireAt={paiement.expiresAt}
                        onCancel={() => setOuverte(false)}
                        onPaid={paye}
                    />
                )}
            </main>
        </div>
    );
}

