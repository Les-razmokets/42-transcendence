import { useEffect, useState } from "react";
import { WS_EVENTS, type Table, type TableRemovedPayload } from "@transcendence/shared";
import { socket, type ErreurTempsReel } from "@/lib/socket";

const DELAI_NOUVEL_ESSAI = 5000;

// suit une table en temps reel : renvoie la table a jour, l'erreur et si elle a ete supprimee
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
		let nouvelEssai: ReturnType<typeof setTimeout> | undefined;
		let tentative = 0;

		// reessaie de rejoindre dans 5 s
		function reessayer() {
			clearTimeout(nouvelEssai);
			nouvelEssai = setTimeout(rejoindre, DELAI_NOUVEL_ESSAI);
		}

		// demande a rejoindre la salle de la table ; ok = on prend l'etat recu
		async function rejoindre() {
			if (annule || !socket.connected)
				return;
			const num = ++tentative;

			try {
				const ack = await socket.timeout(5000).emitWithAck(WS_EVENTS.TABLE_JOIN, {casinoId, tableId});
				if (annule || num !== tentative)
					return;
				if (ack.ok) {
					setTable(ack.snapshot);
					setErreur(null);
					return;
				}
				if (ack.code === 'NOT_FOUND'){
					setSupprimee(true);
					return;
				}
				setErreur(ack.code);
				if (ack.code !== 'INVALID')
					reessayer();
			}
			catch {
				if (annule || num !== tentative || !socket.connected)
					return;
				setErreur('TIMEOUT');
				reessayer();
			}
		}

		// connexion perdue (sauf deconnexion volontaire) : on affiche l'erreur
		function deconnexion(raison?: unknown) {
			if (raison === 'io client disconnect')
				return;
			clearTimeout(nouvelEssai);
			setErreur('DECONNECTE');
		}

		// nouvel etat recu : on le prend si c'est cette table
		function miseAJour(nouvelle: Table) {
			if (nouvelle.id === tableId)
				setTable(nouvelle);
		}

		// la table a ete supprimee : on arrete les essais
		function suppression({tableId: id}: TableRemovedPayload) {
			if (id !== tableId)
				return;
			clearTimeout(nouvelEssai);
			setSupprimee(true);
		}

		socket.on('connect', rejoindre);
		socket.on('disconnect', deconnexion);
		socket.on('connect_error', deconnexion);
		socket.on(WS_EVENTS.TABLE_STATE, miseAJour);
		socket.on(WS_EVENTS.TABLE_REMOVED, suppression);
		socket.on(WS_EVENTS.CASINO_DAY_RESET, rejoindre);

		rejoindre();

		return () => {
			annule = true;
			clearTimeout(nouvelEssai);
			socket.off('connect', rejoindre);
			socket.off('disconnect', deconnexion);
			socket.off('connect_error', deconnexion);
			socket.off(WS_EVENTS.TABLE_STATE, miseAJour);
			socket.off(WS_EVENTS.TABLE_REMOVED, suppression);
			socket.off(WS_EVENTS.CASINO_DAY_RESET, rejoindre);
			socket.emit(WS_EVENTS.TABLE_LEAVE, {tableId});
		};
	}, [casinoId, tableId]);

	return {table, erreur, supprimee};
}
