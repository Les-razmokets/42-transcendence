import { useEffect, useState } from "react";
import { WS_EVENTS, type Table, type TableRemovedPayload } from "@transcendence/shared";
import { socket, type ErreurTempsReel } from "@/lib/socket";
import { initSplineTexture } from "three/examples/jsm/Addons.js";
import { init } from "i18next";
import { releaseAllKeys } from "@testing-library/user-event/dist/cjs/keyboard/index.js";
import { SET_WHATS_NEW_CACHE } from "storybook/internal/core-events";

export function useTableEnDirect(casinoId: string, tableId: string, initiale: Table | null) {
	const [table, setTable] = useState(initiale);
	const [erreur, setErreur] = useState<ErreurTempsReel | null>(null);
	const [supprimee, setSupprimee] = useState(false);

	const [initialeVue, setInitialeVue] = useState(initiale);
	if (initiale !== initialeVue) {
		setInitialeVue(initiale);
		setTable(initiale);
		setErreur(null);
		setSupprimee(false);
	}

	useEffect(() => {
		let annule = false;

		async function rejoindre() {
			try {
				const ack = await socket.timeout(5000).emitWithAck(WS_EVENTS.TABLE_JOIN, {casinoId, tableId});
				if (annule)
					return;
				if (ack.ok) {
					setTable(ack.snapshot);
					setErreur(null);
				}
				else if (ack.code === 'NOT_FOUND')
					setSupprimee(true);
				else
					setErreur(ack.code);
			}
			catch {
				if (!annule)
					setErreur('TIMEOUT');
			}
		}

		function miseAJour(nouvelle: Table) {
			if (nouvelle.id === tableId)
				setTable(nouvelle);
		}

		function suppression({tableId: id}: TableRemovedPayload) {
			if (id === tableId)
				setSupprimee(true);
		}

		socket.on('connect', rejoindre);
		socket.on(WS_EVENTS.TABLE_STATE, miseAJour);
		socket.on(WS_EVENTS.TABLE_REMOVED, suppression);
		socket.on(WS_EVENTS.CASINO_DAY_RESET, rejoindre);

		if (socket.connected)
			rejoindre();

		return () => {
			annule = true;
			socket.off('connect', rejoindre);
			socket.off(WS_EVENTS.TABLE_STATE, miseAJour);
			socket.off(WS_EVENTS.TABLE_REMOVED, suppression);
			socket.off(WS_EVENTS.CASINO_DAY_RESET, rejoindre);
			socket.emit(WS_EVENTS.TABLE_LEAVE, {tableId});
		};
	}, [casinoId, tableId]);

	return {table, erreur, supprimee};
}
