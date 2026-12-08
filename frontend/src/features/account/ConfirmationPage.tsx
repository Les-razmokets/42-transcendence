import { Navigate, useLocation, useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Bouton, QrCode } from "@/design-system";
import { LigneInfo } from "@/design-system/composites/LigneInfo";
import { formaterPrix } from "@/lib/format";
import { referenceReservation } from "./format";
import styles from './ConfirmationPage.module.css';

//temporaire en attendant le back
type Recap = {
    casino: string;
    place: string;
    game: string;
    amount: number;
};

export function ConfirmationPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const { reservationId = ''} = useParams();
    const recap = useLocation().state as Recap | null;

    if (!recap)
        return <Navigate to="/account" replace/>
    
    return (
        <section className={styles.page}>
            <p className={`${styles.secondaire} typo-surtitre`}>{t('confirmation.surtitre')}</p>
            <h1 className="typo-titre-1">{t('confirmation.titre', { casino: recap.casino })}</h1>

            <QrCode valeur={reservationId} taille={196} libelle={t('confirmation.qr')} />
            <p className="typo-libelle">
                {t('confirmation.reference', { ref: referenceReservation(reservationId) })}
            </p>
            <p className={`${styles.secondaire} typo-texte-petit`}>{t('confirmation.consigne')}</p>

            <dl className={styles.recap}>
                <LigneInfo libelle={t('confirmation.place')} valeur={`${recap.place} · ${recap.game}`} />
                <LigneInfo libelle={t('confirmation.buyIn')} valeur={formaterPrix(recap.amount)} />
            </dl>

            <Bouton className={styles.action} onClick={() => navigate('/account')}>
                {t('confirmation.mesReservations')}
            </Bouton>
        </section>
    );
}