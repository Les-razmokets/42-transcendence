import { useTranslation } from "react-i18next";
import { Bouton, QrCode } from "@/design-system";
import { Modale } from "@/design-system/composites/Modale";
import type { ResumeReservation } from "../format";
import styles from './Fenetres.module.css';

type FenetreQrProps = {
    reservation: ResumeReservation;
    onFermer: () => void;
};

export function FenetreQr(props: FenetreQrProps) {
    const { reservation, onFermer } = props;
    const { t } = useTranslation();

    return (
        <Modale
            open
            onClose={onFermer}
            title={t('compte.qr.titre')}
            actions={<Bouton onClick={onFermer}>{t('compte.qr.fermer')}</Bouton>}
        >
            <div className={styles.qr}>
                <QrCode valeur={reservation.reference} libelle={t('compte.reservations.qr')} taille={240}/>
                <span className="typo-titre-3">{reservation.reference}</span>
            </div>
            <p className={`${styles.texte} typo-texte-base`}>
                {reservation.casino} · {reservation.date}
                <br/>
            </p>
            <p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.qr.consigne')}</p>
        </Modale>
    )
}