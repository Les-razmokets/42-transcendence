import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { useSession } from '@/lib/session/contexte';
import { exportMe } from './api';
import { FenetreSuppression } from './FenetreSuppression';
import styles from './ParametresPage.module.css';

export function ParametresPage() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const {user, disconnect} = useSession();
    const [exportEnCours, setExportEnCours] = useState(false);
    const [erreurExport, setErreurExport] = useState(false);
    const [suppression, setSuppression] = useState(false);

    if (!user)
        return null;

    async function telecharger() {
        setExportEnCours(true);
        setErreurExport(false);
        try {
            const data = await exportMe();
            const fichier = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json'});
            const url = URL.createObjectURL(fichier);
            const lien = document.createElement('a');
            lien.href = url;
            lien.download = `floor-my-data-${new Date().toISOString().slice(0, 10)}.json`;
            lien.click();
            URL.revokeObjectURL(url);
        } catch {
            setErreurExport(true);
        } finally {
            setExportEnCours(false);
        }
    }

    async function supprime() {
        await disconnect();
        navigate('/login', { replace: true });
    }

    return (
		<section className={styles.contenu}>
			<h1 className="typo-titre-1">{t('compte.parametres.titre')}</h1>

			<div className={styles.bloc}>
				<h2 className="typo-titre-3">{t('compte.parametres.donnees.titre')}</h2>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.parametres.donnees.texte')}</p>
				{erreurExport && <Notification variante="erreur">{t('compte.parametres.donnees.erreur')}</Notification>}
				<Bouton variante="secondaire" className={styles.action} onClick={() => void telecharger()} disabled={exportEnCours}>
					{exportEnCours ? t('compte.parametres.donnees.envoi') : t('compte.parametres.donnees.telecharger')}
				</Bouton>
			</div>

			<div className={styles.bloc}>
				<h2 className="typo-titre-3">{t('compte.parametres.suppression.titre')}</h2>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.parametres.suppression.texte')}</p>
				<Bouton variante="secondaire" className={styles.action} onClick={() => setSuppression(true)}>
					{t('compte.parametres.suppression.bouton')}
				</Bouton>
			</div>

			{suppression && (
				<FenetreSuppression
					avecMdp={user.hasPassword}
					onFermer={() => setSuppression(false)}
					onSupprimer={() => void supprime()}
				/>
			)}
		</section>
	);
}