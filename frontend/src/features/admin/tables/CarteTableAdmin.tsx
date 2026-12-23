import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import type { Table } from "@transcendence/shared";
import { Badge, Bouton } from "@/design-system";
import { formaterJeu, formaterPrix } from "@/lib/format";
import styles from './Tables.module.css';

type CarteTableAdminProps = {
	table: Table;
	lienGerer: string;
	enCours: boolean;
	onBasculer: (table: Table) => void;
};

// carte d'une table dans la liste : infos, places libres, bouton ouvrir / pause et lien vers sa page
export function CarteTableAdmin(props: CarteTableAdminProps) {
	const {table, lienGerer, enCours, onBasculer} = props;
	const {t} = useTranslation();

	const ouverte = table.status === 'OPEN';
	const places = [...table.seats].sort((a, b) => a.seatNumber - b.seatNumber);
	const libres = places.filter((s) => s.status === 'FREE').length;

	return (
		<article className={styles.carte}>
			<div className={styles.entete}>
				<div className={styles.titre}>
					<h2 className="typo-titre-3">{table.name}</h2>
					<span className={`${styles.secondaire} typo-texte-petit`}>{formaterJeu(table)}</span>
				</div>
				<Badge variante={ouverte ? 'info' : 'alerte'}>
					{ouverte ? t('admin.ecranTables.ouverte') : t('admin.ecranTables.enPause')}
				</Badge>
			</div>

			<div className={styles.places}>
				<div className={styles.pastilles} aria-hidden="true">
					{places.map((s) => (
						<span key={s.id}
						className={`${styles.pastille} ${s.status === 'FREE' ? styles.libre : styles.occupee}`}
						/>
					))}
				</div>
				<span className="typo-texte-fort">
					{t('admin.ecranTables.placesLibres', {libres, total: places.length})}
				</span>
			</div>

			<div className={styles.pied}>
				<div className={styles.argent}>
					<span className={`${styles.secondaire} typo-legende`}>{t('admin.ecranTables.argentSurTable')}</span>
					<span className="typo-texte-fort">{formaterPrix(table.moneyOnTable)}</span>
				</div>

				<div className={styles.actions}>
					<Bouton
						type="button"
						variante="secondaire"
						disabled={enCours}
						onClick={() => onBasculer(table)}
						aria-label={t(
							ouverte ? 'admin.ecranTables.mettreEnPauseQui' : 'admin.ecranTables.ouvrirQui',
							{nom: table.name},
						)}
					>
						{ouverte ? t('admin.ecranTables.mettreEnPause') : t('admin.ecranTables.ouvrir')}
					</Bouton>
					<Link
						to={lienGerer}
						className={styles.gerer}
						aria-label={t('admin.ecranTables.gererQui', {nom: table.name})}
					>
						{t('admin.ecranTables.gerer')}
					</Link>
				</div>
			</div>
		</article>
	);
}
