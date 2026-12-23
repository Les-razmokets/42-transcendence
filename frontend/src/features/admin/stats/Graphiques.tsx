import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { CasinoStats } from '@transcendence/shared';
import { Selecteur } from '@/design-system/composites/Selecteur';
import { formaterPrix } from '@/lib/format';
import { formaterJour, proportion } from './calculs';
import styles from './Graphiques.module.css';

// ce que mesurent les barres : l'argent ou le nombre de reservations
export type Mesure = 'montant' | 'reservations';

type GraphiquesProps = {
	stats: CasinoStats;
	// gardee par la page : elle survit aux chargements (pendant lesquels les graphiques sont retires)
	mesure: Mesure;
	onChangerMesure: (mesure: Mesure) => void;
};

// deux graphiques en barres, sans bibliotheque : la longueur de chaque barre est un % de la plus grande
export function Graphiques({ stats, mesure, onChangerMesure }: GraphiquesProps) {
	const { t } = useTranslation();
	const nom = useId();

	// la valeur qui fixe la longueur des barres, selon la mesure choisie
	const valeurJour = (j: CasinoStats['byDay'][number]) => (mesure === 'montant' ? j.collected : j.reservations);
	const valeurTable = (tb: CasinoStats['byTable'][number]) => (mesure === 'montant' ? tb.net : tb.reservations);

	const jours = stats.byDay;
	const maxJour = Math.max(0, ...jours.map(valeurJour));
	// la premiere table selon la mesure choisie (copie : sort modifie le tableau sur place)
	const parTable = [...stats.byTable].sort((a, b) => valeurTable(b) - valeurTable(a));
	const maxTable = Math.max(0, ...parTable.map(valeurTable));

	const titreJours = t(mesure === 'montant' ? 'admin.ecranStats.parJour' : 'admin.ecranStats.parJourReservations');

	return (
		<div className={styles.graphiques}>
			<Selecteur
				className={styles.choix}
				libelle={t('admin.ecranStats.mesure')}
				name={nom}
				options={[
					{ valeur: 'montant', libelle: t('admin.ecranStats.mesureMontant') },
					{ valeur: 'reservations', libelle: t('admin.ecranStats.mesureReservations') },
				]}
				valeur={mesure}
				onChange={(v) => onChangerMesure(v as Mesure)}
			/>

			<section className={styles.bloc}>
				<h2 className="typo-titre-3">{titreJours}</h2>
				{maxJour === 0 ? (
					<p className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranStats.aucuneDonnee')}</p>
				) : (
					<>
						<ol className={styles.barres} aria-label={titreJours}>
							{jours.map((j) => {
								const detail = t('admin.ecranStats.jourDetail', {
									count: j.reservations,
									jour: formaterJour(j.day),
									montant: formaterPrix(j.collected),
								});
								return (
									<li key={j.day} className={styles.jour} title={detail} aria-label={detail}>
										<span className={styles.barre} style={{ height: `${proportion(valeurJour(j), maxJour)}%` }} />
									</li>
								);
							})}
						</ol>
						<div className={`${styles.axe} ${styles.secondaire} typo-legende`}>
							<span>{formaterJour(jours[0].day)}</span>
							{/* une periode d'un seul jour : pas deux fois la meme date */}
							{jours.length > 1 && <span>{formaterJour(jours[jours.length - 1].day)}</span>}
						</div>
					</>
				)}
			</section>

			<section className={styles.bloc}>
				<h2 className="typo-titre-3">{t('admin.ecranStats.parTable')}</h2>
				{parTable.length === 0 ? (
					<p className={`${styles.secondaire} typo-texte-petit`}>{t('admin.ecranStats.aucuneDonnee')}</p>
				) : (
					<ul className={styles.lignes} aria-label={t('admin.ecranStats.parTable')}>
						{parTable.map((tb) => (
							<li key={tb.tableId} className={styles.ligne}>
								<div className={styles.ligneTexte}>
									<span className="typo-texte-fort">{tb.name}</span>
									<span className={`${styles.secondaire} typo-texte-petit`}>
										{t('admin.ecranStats.tableDetail', { count: tb.reservations, montant: formaterPrix(tb.net) })}
									</span>
								</div>
								<span className={styles.jauge}>
									<span className={styles.remplissage} style={{ width: `${proportion(valeurTable(tb), maxTable)}%` }} />
								</span>
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}
