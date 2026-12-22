import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { MyPayment } from "@transcendence/shared";
import { Bouton, QrCode } from "@/design-system";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { formaterHeure, formaterJour, formaterPrix } from "@/lib/format";
import { useSession } from "@/lib/session/contexte";
import { peutReserver } from "@/lib/session/droit";
import { getMyPayment } from "../api";
import { etatConfirmation, referenceReservation, type EtatConfirmation } from "../format";
import styles from './ConfirmationPage.module.css';

const DELAI_MS = 2000;
const ESSAIS_MAX = 15;

type Etat = EtatConfirmation | 'chargement' | 'lent' | 'erreur';

export function ConfirmationPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { reservationId = '' } = useParams();
    const [recherche] = useSearchParams();
    const echecStripe = recherche.get('redirect_status') === 'failed';
    const [etat, setEtat] = useState<Etat>('chargement');
    const [paiement, setPaiement] = useState<MyPayment | null>(null);
    // un ADMIN n'a pas de reservation : pas d'appel (403), page « introuvable »
    const autorise = peutReserver(useSession().user);

    useEffect(() => {
        if (echecStripe || !autorise)
            return;
        let actif = true;
        let minuteur: ReturnType<typeof setTimeout> | undefined;
        let essais = 0;

        function verifier() {
            getMyPayment()
                .then((liste) => {
                    if (!actif)
                        return;
                    const p = liste.find((x) => x.reservation.id === reservationId);
                    const suivant = etatConfirmation(p);
                    essais += 1;
                    setPaiement(p ?? null);
                    if (suivant === 'enCours' && essais >= ESSAIS_MAX)
                        setEtat('lent');
                    else
                        setEtat(suivant);
                    if (suivant === 'enCours' && essais < ESSAIS_MAX)
                        minuteur = setTimeout(verifier, DELAI_MS);
                })
                .catch(() => {
                    if (actif)
                        setEtat('erreur');
                });
        }

        verifier();
        return () => {
            actif = false;
            clearTimeout(minuteur);
        };
    }, [reservationId, echecStripe, autorise]);

    const affiche: Etat = echecStripe ? 'echec' : !autorise ? 'introuvable' : etat;

    if (affiche !== 'confirmee' || paiement === null) {
        const cle = affiche === 'chargement' ? 'enCours' : affiche;
        const attente = cle === 'enCours';
        return (
            <section className={styles.page} aria-live="polite">
                <h1 className="typo-titre-2">{t(`confirmation.etats.${cle}.titre`)}</h1>
                <p className={`${styles.secondaire} typo-texte-base`}>{t(`confirmation.etats.${cle}.texte`)}</p>
                {!attente && (
                    cle === 'echec'
                        ? <Bouton className={styles.action} onClick={() => navigate('/')}>{t('confirmation.retourTables')}</Bouton>
                        : <Bouton className={styles.action} onClick={() => navigate('/account')}>{t('confirmation.mesReservations')}</Bouton>
                )}
            </section>
        );
    }

    const { reservation } = paiement;
    const arrivee = new Date(reservation.arrivalAt);
    const reference = referenceReservation(reservation.id);

    return (
        <section className={styles.page}>
            <p className={`${styles.secondaire} typo-surtitre`}>{t('confirmation.surtitre')}</p>
            <h1 className="typo-titre-1">{t('confirmation.titre', { casino: reservation.seat.table.casino.name })}</h1>

            <QrCode valeur={reference} taille={196} libelle={t('confirmation.qr')} />
            <p className="typo-libelle">{t('confirmation.reference', { ref: reference })}</p>
            <p className={`${styles.secondaire} typo-texte-petit`}>{t('confirmation.consigne')}</p>

            <dl className={styles.recap}>
                <LigneInfo libelle={t('confirmation.date')} valeur={`${formaterJour(arrivee)} · ${formaterHeure(arrivee)}`} />
                <LigneInfo
                    libelle={t('confirmation.place')}
                    valeur={t('compte.reservations.place', {
                        table: reservation.seat.table.name,
                        place: reservation.seat.seatNumber,
                    })}
                />
                <LigneInfo libelle={t('confirmation.buyIn')} valeur={formaterPrix(paiement.amount)} />
            </dl>

            <Bouton className={styles.action} onClick={() => navigate('/account')}>
                {t('confirmation.mesReservations')}
            </Bouton>
        </section>
    );
}