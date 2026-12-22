import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { Modale } from '@/design-system/composites/Modale';
import { ApiError } from '@/lib/api';
import { cancelReservation } from '../api';
import type { ResumeReservation } from '../format';
import styles from './Fenetres.module.css';

type FenetreAnnulationProps = {
    reservation: ResumeReservation;
    onFermer: () => void;
    onAnnulee: () => void;
};

export function FenetreAnnulation({ reservation, onFermer, onAnnulee }: FenetreAnnulationProps) {
    const { t } = useTranslation();
    const [envoi, setEnvoi] = useState(false);
    const [erreur, setErreur] = useState<string | null>(null);

    async function confirmer() {
        setEnvoi(true);
        setErreur(null);
        try {
            await cancelReservation(reservation.id);
            onAnnulee();
        } catch (e) {
            if (e instanceof ApiError && (e.status === 409 || e.status === 404))
                setErreur(t('compte.annulation.erreurImpossible'));
            else
                setErreur(t('compte.annulation.erreur'));
            setEnvoi(false);
        }
    }

    return (
        <Modale
            open
            onClose={() => { if (!envoi) onFermer(); }}
            title={t('compte.annulation.titre')}
            actions={
                <>
                    <Bouton variante="secondaire" onClick={onFermer} disabled={envoi}>
                        {t('compte.annulation.garder')}
                    </Bouton>
                    <Bouton variante="accent" onClick={() => void confirmer()} disabled={envoi}>
                        {envoi ? t('compte.annulation.envoi') : t('compte.annulation.confirmer')}
                    </Bouton>
                </>
            }
        >
            <p className={`${styles.texte} typo-texte-base`}>
                {reservation.casino} · {reservation.date}
                <br />
                {reservation.place}
            </p>
            <p className={`${styles.secondaire} typo-texte-petit`}>
                {t('compte.annulation.remboursement', { montant: reservation.montant })}
            </p>
            {erreur && <Notification variante="erreur">{erreur}</Notification>}
        </Modale>
    );
}