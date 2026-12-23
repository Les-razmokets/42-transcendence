import { useState } from 'react';
import { useLoaderData, useNavigate, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { EnTeteTable } from '@/design-system/composites/EnTete';
import { useSession } from '@/lib/session/contexte';
import { SceneTable } from '@/three';
import { formaterJeu, formaterHeure } from '@/lib/format';
import { buyInLimits, type Reservation, type Table } from '@transcendence/shared';
import { librePourMoi, placesTable } from './format';
import { createPayment, createReservation, getMyReservations, getMyPayments } from './api';
import { LegendePlaces } from './LegendePlaces';
import { BuyIn } from './buyin/BuyIn';
import { PayementModal, type Prep } from './payment/PayementModal';
import { useTableEnDirect } from './direct/useTableEnDirect';
import type { loadTable } from './loader';
import styles from './TablePage.module.css';
import { ApiError } from '@/lib/api';
import { NotFoundPage } from '../erreur/NotFoundPage';
import { peutReserver } from '@/lib/session/droit';

type Etape = 'choix' | 'descente' | 'assis';

const DELAI_PAIEMENT = 15 * 60 * 1000;

// la demande de paiment ce que le joueur veut 
type Demande = {
    seatId: string;
    place: number;
    montant: number;
    arrivee: number;
};

// met en statut pending au clic sur payer 
type Paiement = {
    reservationId: string;
    seatId: string;
    place: number;
    arrivee: number;
    expiresAt: number;
};

//fonction qui permet en cas de rechargement de la page de pouvoir continuer sa resa si on est en Pending_payement pour ne pas la bloquer 15 min pour tout le monde
//elle reste visible et dispo pour nous
function versPaiement(r: Reservation, table: Table): Paiement | null {
    const seat = table.seats.find((s) => s.id === r.seatId);
    if (!seat)
        return null;
    return {
        reservationId: r.id,
        seatId: r.seatId,
        place: seat.seatNumber,
        arrivee: new Date(r.arrivalAt).getTime(),
        expiresAt: new Date(r.createdAt).getTime() + DELAI_PAIEMENT,
    };
}

export function TablePage() {
    const donnees = useLoaderData<typeof loadTable>();
    const { user } = useSession();
    const autorise = peutReserver(user);
    const { t } = useTranslation();
    const navigate = useNavigate();
    //paiement = la resa en attente, on la recupere du loader apres un rechargement
    const [paiement, setPaiement] = useState<Paiement | null>(() => donnees && donnees !== 'introuvable' && donnees.enAttente ? versPaiement(donnees.enAttente, donnees.table) : null);
    const [choisie, setChoisie] = useState<number | null>(() => paiement ? paiement.place - 1 : null);
    const [etape, setEtape] = useState<Etape>('choix');
    const [assise, setAssise] = useState(false);
	const [demande, setDemande] = useState<Demande | null>(null);
    const [erreur, setErreur] = useState<string | null>(null);
    const [placePerdue, setPlacePerdue] = useState(false);
	const {casinoId = '', tableId = ''} = useParams();
    const tableInitiale = donnees && donnees !== 'introuvable' ? donnees.table : null;
	const direct = useTableEnDirect(casinoId, tableId, tableInitiale);

    if (!user)
        return null;
    if (donnees === 'introuvable')
        return <NotFoundPage />;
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

    //ma resa en attente bloque la place des autres pas pour moi
    const maPlace = paiement?.seatId ?? null;
	const libres = table.seats.filter((s) => librePourMoi(s, maPlace)).length;
	const enPause = table.status !== 'OPEN';

	const placeChoisie = choisie === null ? undefined : table.seats.find((s) => s.seatNumber === choisie + 1);
	if (choisie !== null && demande === null && (enPause || !placeChoisie || !librePourMoi(placeChoisie, maPlace))) {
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

    // reservation en attente durant les 15 min du pending
    function paiementEnCours(): Paiement | null {
        return paiement !== null && Date.now() < paiement.expiresAt ? paiement : null;
    }

    //dit au joueur quelle reservation l'attend
    function messageEnAttente(p: Paiement): string {
        return t('table.paiement.erreurEnAttente', {
            place: p.place,
            heure: formaterHeure(new Date(p.arrivee)),
            fin: formaterHeure(new Date(p.expiresAt)),
        });
    }

    //transforme le code erreur du serveur en message pour le joueur
    function messageErreur(e: unknown): string {
        if (e instanceof ApiError && e.status === 409)
            return t('table.paiement.erreurConflit');
        if (e instanceof ApiError && e.status === 400)
            return t('table.paiement.erreurDemande');
        if (e instanceof ApiError && e.status === 403)
            return t('table.buyIn.reserveJoueurs');
        return t('table.paiement.erreur');
    }

    // l'action de continuer ouvre uniquement la modal pas d'appel api la place est pas encore bloquer
    function continuer(montant: number, arrival: Date) {
        if (!autorise)
            return;
        if (choisie === null)
            return;
        const seat = table.seats.find((s) => s.seatNumber === choisie + 1);
        if (!seat)
            return;
        
        const enCours = paiementEnCours();
        if (enCours !== null && (enCours.seatId !== seat.id || enCours.arrivee !== arrival.getTime())) {
            setErreur(messageEnAttente(enCours));
            return;
        }
        setErreur(null);
        setDemande({ seatId: seat.id, place: seat.seatNumber, montant, arrivee: arrival.getTime()});
    }

	// la reservation en attente est sur une autre table : on dit au joueur ou elle se trouve
    async function messageAutreTable(r: Reservation): Promise<string> {
        const paiementResa = (await getMyPayments().catch(() => [])).find((p) => p.reservation.id === r.id);
        if (!paiementResa)
            return t('table.paiement.erreurAutreEnAttente');
        const { seat, arrivalAt } = paiementResa.reservation;
        return t('table.paiement.erreurAutreTable', {
            casino: seat.table.casino.name,
            table: seat.table.name,
            place: seat.seatNumber,
            heure: formaterHeure(new Date(arrivalAt)),
            fin: formaterHeure(new Date(new Date(r.createdAt).getTime() + DELAI_PAIEMENT)),
        });
    }

	//creer la resa ou retrouver celle en attente
	//renvoie l'id a payer, ou le message qui explique quelle reservation bloque
    async function reserver(d: Demande): Promise<string | { message: string }> {
        try {
            return (await createReservation(d.seatId, new Date(d.arrivee))).id;
        } catch (e) {
            //409 peut venir d'une resa en attente
            if (!(e instanceof ApiError) || e.status !== 409)
                throw e;
            //si la page oubli la resa on la redemande au back
            const enAttente = (await getMyReservations()).find((r) => r.status === 'PENDING_PAYMENT');
            //aucune en attente
            if (!enAttente)
                throw e;
            //meme place et meme heure : on reprend la resa au lieu d'en creer une
            if (enAttente.seatId === d.seatId && new Date(enAttente.arrivalAt).getTime() === d.arrivee)
                return enAttente.id;
            //sur cette table : on la garde pour pouvoir la reprendre
            const attente = versPaiement(enAttente, table);
            if (attente) {
                setPaiement(attente);
                return { message: messageEnAttente(attente) };
            }
            //sur une autre table : on dit laquelle
            return { message: await messageAutreTable(enAttente) };
        }
    }

    //a partir d'ici au clique le pending est créer 
    async function preparer(d: Demande): Promise<Prep> {
        try {
            const enCours = paiementEnCours();
            const same = enCours !== null && enCours.seatId === d.seatId && enCours.arrivee === d.arrivee;
            const resulat = same ? enCours.reservationId : await reserver(d);
            if (typeof resulat !== 'string')
                return { ok: false, message: resulat.message};
            const reservationId = resulat;
            //demande a stripe de quoi payer et la date limite des 15 min
            const { clientSecret, expiresAt } = await createPayment(reservationId, d.montant);
            setPaiement({
                reservationId,
                seatId: d.seatId,
                place: d.place,
                arrivee: d.arrivee,
                expiresAt: new Date(expiresAt).getTime(),
            });
            return { ok: true, reservationId, clientSecret};
        }  catch (e) {
            if (e instanceof ApiError && e.status === 409)
                setPaiement(null);
            return { ok: false, message: messageErreur(e)};
        }      
    }

    //paiement reussi on va sur la page de confirmation
    function paye(reservationId: string) {
        navigate(`/reservations/${reservationId}`);
    }

    const titre = etape === 'assis' && choisie !== null
        ? t('table.titrePlace', { place: choisie + 1, table: table.name })
        : casino.name;
    const details = etape === 'assis'
        ? `${casino.name} · ${formaterJeu(table)}`
        : `${table.name} · ${formaterJeu(table)}`;
    //place garder
    //fin du pending a afficher si la demande correspond a la place gardee
    const gardee = demande !== null && paiement !== null 
        && paiement.seatId === demande.seatId && paiement.arrivee === demande.arrivee
        ? paiement.expiresAt
        : null; 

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
                <div className={`${styles.scene} zoom-table`} style={{ viewTransitionName: `table-${table.id}` }}>
                    <SceneTable
                        places={placesTable(table, choisie, maPlace)}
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
                        bloque={!autorise}
						details={details}
						{...buyInLimits(table.bigBlind * 100)}
                        onContinue={continuer}
					/>
                    </>
				)}
				{demande !== null && (
                    <PayementModal
                        key={`${demande.seatId}-${demande.arrivee}-${demande.montant}`}
                        casino={casino.name}
                        place={t('table.paiement.valeurPlace', {table: table.name, place: demande.place})}
                        game={formaterJeu(table)}
                        amount={demande.montant}
                        expireAt={gardee}
                        preparer={() => preparer(demande)}
                        onCancel={() => setDemande(null)}
                        onPaid={paye}
                    />
                )}
            </main>
        </div>
    );
}

