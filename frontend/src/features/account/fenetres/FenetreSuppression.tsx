import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Bouton, ChampSaisie, Notification } from "@/design-system";
import { Modale } from "@/design-system/composites/Modale";
import { ApiError } from "@/lib/api";
import { deleteMe } from "../api";
import styles from './Fenetres.module.css';

type FenetreSuppressionProps = {
    avecMdp: boolean;
    onFermer: () => void;
    onSupprimer: () => void;
};

export function FenetreSuppression(props: FenetreSuppressionProps) {
    const { avecMdp, onFermer, onSupprimer} = props;
    const { t } = useTranslation();
    const [motDePasse, setMotDePasse] = useState('');
    const [erreurChamp, setErreurChamp] = useState<string | null>(null);
    const [erreur, setErreur] = useState<string | null>(null);
    const [envoi, setEnvoi] = useState(false);

    async function confirmer(e: FormEvent) {
        e.preventDefault();
        if (envoi)
            return;
        if (avecMdp && motDePasse === '') {
            setErreur(t('compte.suppression.erreurMotDePasseVide'));
            return;
        }
        setEnvoi(true);
        setErreur(null);
        setErreurChamp(null);
        try {
            await deleteMe(avecMdp ? motDePasse : undefined);
            onSupprimer();
        } catch (err) {
            if (err instanceof ApiError && err.status === 403) {
                if (avecMdp)
                    setErreurChamp(t('compte.suppression.erreurMotDePasse'));
                else
                    setErreur(t('compte.suppression.erreurSession'));
            }
            else if (err instanceof ApiError && err.status === 409 && err.message.includes('owner'))
                setErreur(t('compte.suppression.erreurProprietaire'));
            else if (err instanceof ApiError && err.status === 409 && err.message.includes('session'))
                setErreur(t('compte.suppression.erreurAssis'));
            else
                setErreur(t('compte.suppression.erreur'));
            setEnvoi(false);
        }
    }

    return (
        <Modale
            open
            onClose={() => { if (!envoi) onFermer(); }}
            title={t('compte.suppression.titre')}
            actions={
                <>
                    <Bouton variante="secondaire" onClick={onFermer} disabled={envoi}>
                        {t('compte.suppression.garder')}
                    </Bouton>
                    <Bouton variante="accent" type="submit" form="form-suppression" disabled={envoi}>
                        {envoi ? t('compte.suppression.envoi') : t('compte.suppression.confirmer')}
                    </Bouton>
                </>
            }
        >
            <p className={`${styles.texte} typo-texte-base`}>{t('compte.suppression.consequences')}</p>
            <form id="form-suppression" onSubmit={(e) => void confirmer(e)} noValidate>
                {avecMdp ? (
                    <ChampSaisie
                        libelle={t('compte.suppression.motDePasse')}
                        type="password"
                        autoComplete="current-password"
                        value={motDePasse}
                        onChange={(e) => { setMotDePasse(e.target.value); setErreurChamp(null); }}
                        erreur={erreurChamp ?? undefined}
                    />
                ) : (
                    <p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.suppression.compte42')}</p>
                )}
            </form>
            {erreur && <Notification variante="erreur">{erreur}</Notification>}
        </Modale>
    );
}