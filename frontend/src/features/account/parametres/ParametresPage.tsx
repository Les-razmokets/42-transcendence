import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { Bouton, Notification } from '@/design-system';
import { useSession } from '@/lib/session/contexte';
import { exportMe } from '../api';
import { FenetreSuppression } from '../fenetres/FenetreSuppression';
import { LANGUES } from '@/lib/langues';
import { Option } from '@/design-system/composites/Option';
import styles from './ParametresPage.module.css';

//langue, telechargement des donnees et suppression du compte
export function ParametresPage() {
    const { t, i18n } = useTranslation();
    const navigate = useNavigate();
    const {user, disconnect} = useSession();
    const [exportEnCours, setExportEnCours] = useState(false);
    const [erreurExport, setErreurExport] = useState(false);
    const [suppression, setSuppression] = useState(false);

    if (!user)
        return null;

    const langueActuelle = i18n.resolvedLanguage ?? 'en';

    //on fabrique un fichier json et un lien invisible qu'on clique pour le telecharger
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

    //compte supprime : on deconnecte et retour au login
    async function supprime() {
        await disconnect();
        navigate('/login', { replace: true });
    }

    return (
		<section className={styles.contenu}>
			<h1 className="typo-titre-1">{t('compte.parametres.titre')}</h1>


            <div className={styles.bloc}>
				<h2 className="typo-titre-3">{t('commun.langue')}</h2>
				<p className={`${styles.secondaire} typo-texte-petit`}>{t('compte.parametres.langue.texte')}</p>
				<div role="radiogroup" aria-label={t('commun.langue')} className={styles.langues}>
					{LANGUES.map((langue) => (
						<Option
							key={langue.valeur}
							name="langue"
							value={langue.valeur}
							libelle={langue.libelle}
							description={langue.valeur === langueActuelle ? t('compte.parametres.langue.actuelle') : undefined}
							checked={langue.valeur === langueActuelle}
							onChange={() => void i18n.changeLanguage(langue.valeur)}
						/>
					))}
				</div>
			</div>

            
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