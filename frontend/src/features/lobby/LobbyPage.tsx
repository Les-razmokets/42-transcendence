import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Table, type TableRemovedPayload, WS_EVENTS } from "@transcendence/shared";
import { socket } from "@/lib/socket";
import { Notification } from "@/design-system";
import { CarteTable } from "@/design-system/composites/CarteTable";
import { MenuDeroulant } from "@/design-system/composites/MenuDeroulant";
import { getCasinos, getTables } from "./api";
import { details, toPlaces, AUCUN_FILTRE, filtrerTables, type Filtres, optionsFiltres } from "./format";
import styles from './LobbyPage.module.css';

export function LobbyPage() {
	const { t } = useTranslation();
	const [tables, setTables] = useState<Table[]>([]);
	const [casinos, setCasinos] = useState<Map<string, string>>(new Map());
	const [load, setLoad] = useState(true);
	const [error, setError] = useState(false);
	const [filtres, setFiltres] = useState<Filtres>(AUCUN_FILTRE);

    const casinosRef = useRef(casinos);
	useEffect(() => {
    let annule = false;

    async function charger() {
        try {
            // Les tables sont rangées par casino : il faut d'abord la liste des casinos
            const listeCasinos = await getCasinos();
            const listeTables = (await Promise.all(listeCasinos.map((c) => getTables(c.id)))).flat();
            if (annule)
				return;
            const carteCasinos = new Map(listeCasinos.map((c) => [c.id, c.name]));
            casinosRef.current = carteCasinos;
            setTables(listeTables.filter((table) => table.status === 'OPEN'));
            setCasinos(carteCasinos);
            setError(false);
        } catch {
            if (!annule)
				setError(true);
        } finally {
            if (!annule)
				setLoad(false);
        }
    }

    function comparerTables(a: Table, b: Table) {
	    const casinoA = casinosRef.current.get(a.casinoId) ?? '';
	    const casinoB = casinosRef.current.get(b.casinoId) ?? '';
	    return casinoA.localeCompare(casinoB) || a.name.localeCompare(b.name);
    }

    function onTable(table: Table) {
        if (annule)
            return;
        if (table.status !== 'OPEN') {
            setTables((prev) => prev.filter((t) => t.id !== table.id));
            return;
        }
        if (!casinosRef.current.has(table.casinoId)) {
            void charger();
            return;
        }
        setTables((prev) => {
            const index = prev.findIndex((t) => t.id === table.id);
            if (index === -1) {
                return [...prev, table].sort(comparerTables);
            }
            const next = [...prev];
            next[index] = table;
            return next;
        });
    }

    function onTableRemoved(payload: TableRemovedPayload) {
        if (annule)
            return;
        setTables((prev) => prev.filter((t) => t.id !== payload.tableId));
    }

		charger();
        socket.on('connect', charger);
		socket.on(WS_EVENTS.CASINO_DAY_RESET, charger);
        socket.on(WS_EVENTS.LOBBY_TABLE, onTable);
        socket.on(WS_EVENTS.LOBBY_TABLE_REMOVED, onTableRemoved)
		return () => {
			annule = true;
            socket.off('connect', charger);
			socket.off(WS_EVENTS.CASINO_DAY_RESET, charger);
            socket.off(WS_EVENTS.LOBBY_TABLE, onTable);
            socket.off(WS_EVENTS.LOBBY_TABLE_REMOVED, onTableRemoved)
		};
	}, []);

	if (load)
		return null;
	if (error)
		return <Notification variante="erreur">{t('lobby.erreurChargement')}</Notification>

	if (tables.length === 0)
		return <p className="typo-texte-base">{t('lobby.aucuneTable')}</p>

	const options = optionsFiltres(tables, casinos);
	const visibles = filtrerTables(tables, casinos, filtres);

	function changer(cle: keyof Filtres) {
		return (valeur: string | null) => setFiltres((avant) => ({...avant, [cle]: valeur}))
	}

	return (
        <div className={styles.lobby}>
            <div className={styles.filtres} role="group" aria-label={t('lobby.filtres.titre')}>
                <MenuDeroulant
                    libelle={t('lobby.filtres.casino')}
                    options={options.casino}
                    valeur={filtres.casino}
                    onChange={changer('casino')}
                />
                <MenuDeroulant
                    libelle={t('lobby.filtres.jeu')}
                    options={options.jeu}
                    valeur={filtres.jeu}
                    onChange={changer('jeu')}
                />
                <MenuDeroulant
                    libelle={t('lobby.filtres.blindes')}
                    options={options.blindes}
                    valeur={filtres.blindes}
                    onChange={changer('blindes')}
                />
            </div>

            {visibles.length === 0 ? (
                <p className="typo-texte-base">{t('lobby.filtres.aucunResultat')}</p>
            ) : (
                <ul className={styles.grille}>
                    {visibles.map((table) => (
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
            )}
        </div>
    );
}
