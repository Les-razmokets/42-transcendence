import { useTranslation } from 'react-i18next';
import type { Table } from '@transcendence/shared';
import { Badge, Bouton } from '@/design-system';
import styles from './Tables.module.css';

export type Place = Table['seats'][number];

type PlacesTableProps = {
	places: Place[];
	tableEnPause: boolean;
	enCours: number | null;
	onBasculer: (place: Place) => void;
};

// liste des places d'une table, triees par numero, avec un bouton pour liberer / occuper
export function PlacesTable(props: PlacesTableProps) {
	const { places, tableEnPause, enCours, onBasculer } = props;
	const { t } = useTranslation();

	const triees = [...places].sort((a, b) => a.seatNumber - b.seatNumber);

	return (
		<ul className={styles.listePlaces}>
			{triees.map((p) => {
				const libre = p.status === 'FREE';

				return (
					<li
						key={p.id}
						className={`${styles.place} ${libre ? styles.placeLibre : styles.placeOccupee}`}
					>
						<span className="typo-texte-fort">
							{t('admin.pageTable.place', { numero: p.seatNumber })}
						</span>
						<Badge variante={libre ? 'neutre' : 'info'}>
							{libre ? t('admin.pageTable.libre') : t('admin.pageTable.occupee')}
						</Badge>
						<Bouton
							type="button"
							variante="secondaire"
							disabled={enCours === p.seatNumber || (libre && tableEnPause)}
							onClick={() => onBasculer(p)}
							aria-label={t(
								libre ? 'admin.pageTable.occuperQui' : 'admin.pageTable.libererQui',
								{ numero: p.seatNumber },
							)}
						>
							{libre ? t('admin.pageTable.occuper') : t('admin.pageTable.liberer')}
						</Bouton>
					</li>
				);
			})}
		</ul>
	);
}
