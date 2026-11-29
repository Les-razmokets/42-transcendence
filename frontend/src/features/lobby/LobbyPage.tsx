import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Table } from "@transcendence/shared";
import { Notification } from "@/design-system";
import { CarteTable } from "@/design-system/composites/CarteTable";
import { getCasinos, getTables } from "./api";
import { details, toPlaces } from "./format";
import styles from './LobbyPage.module.css';

export function LobbyPage() {
	const { t } = useTranslation();
	const [tables, setTables] = useState<Table[]>([]);
	const [casinos, setCasinos] = useState<Map<string, string>>(new Map());
	const [load, setLoad] = useState(true);
	const [error, setError] = useState(false);

	useEffect(() => {
    let annule = false;

    async function charger() {
        try {
            // Les tables sont rangées par casino : il faut d'abord la liste des casinos
            const listeCasinos = await getCasinos();
            const listeTables = (await Promise.all(listeCasinos.map((c) => getTables(c.id)))).flat();
            if (annule) 
				return;
            setTables(listeTables.filter((table) => table.status === 'OPEN'));
            setCasinos(new Map(listeCasinos.map((c) => [c.id, c.name])));
        } catch {
            if (!annule) 
				setError(true);
        } finally {
            if (!annule) 
				setLoad(false);
        }
    }

		charger();
		return () => { annule = true; };
	}, []);

	if (load)
		return null;
	if (error)
		return <Notification variante="erreur">{t('lobby.erreurChargement')}</Notification>
	
	if (tables.length === 0)
		return <p className="typo-texte-base">{t('lobby.aucuneTable')}</p>
	
	return (
		<ul className={styles.grille}>
			{tables.map((table) => (
				<li key={table.id}>
					<CarteTable
						casino={casinos.get(table.casinoId) ?? ''}
						details={details(table, t)}
						places={toPlaces(table)}
						link={`/casinos/${table.casinoId}/tables/${table.id}`}
						nomTransition={`table-${table.id}`}
					/>
				</li>
			))}
		</ul>
	);
}