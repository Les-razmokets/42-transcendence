import { useEffect, useState } from 'react';
import { WS_EVENTS, type StaffRevokedPayload } from '@transcendence/shared';
import { socket, type ErreurTempsReel } from '@/lib/socket';
import { useSession } from '@/lib/session/contexte';

const DELAI_NOUVEL_ESSAI = 5000;

export const roomStaff = new EventTarget();

// entre dans la salle staff du casino (temps reel) et renvoie l'erreur s'il y en a une
export function useStaffRoom(casinoId: string, actif: boolean): ErreurTempsReel | null {
	const { connect } = useSession();
	const [erreur, setErreur] = useState<ErreurTempsReel | null>(null);

	useEffect(() => {
		if (!actif)
			return;
		let annule = false;
		let nouvelEssai: ReturnType<typeof setTimeout> | undefined
		let tentative = 0;

		// reessaie de rejoindre dans 5 s
		function reessayer() {
			clearTimeout(nouvelEssai);
			nouvelEssai = setTimeout(rejoindre, DELAI_NOUVEL_ESSAI);
		}

		// demande a rejoindre la salle ; ok = previent les pages (« rejointe »), sinon erreur et nouvel essai
		async function rejoindre() {
			if (!socket.connected || annule)
				return;
			const num = ++tentative;
			try {
				const ack = await socket.timeout(5000).emitWithAck(WS_EVENTS.STAFF_JOIN, {casinoId});
				if (annule || num !== tentative)
					return;
				if (ack.ok) {
					setErreur(null);
					roomStaff.dispatchEvent(new Event('rejointe'));
					return;
				}
				setErreur(ack.code);
				if (ack.code === 'NOT_FOUND')
					connect().catch(() => {});
				else if (ack.code !== 'INVALID')
					reessayer();
			}
			catch {
				if (annule || !socket.connected || num !== tentative)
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

		// acces retire pour ce casino : erreur et on recharge la session
		function revoque(payload: StaffRevokedPayload) {
			if (payload.casinoId !== casinoId)
				return;
			setErreur('NOT_FOUND');
			connect().catch(() => {});
		}

		socket.on('connect', rejoindre);
		socket.on('disconnect', deconnexion);
		socket.on('connect_error', deconnexion);
		socket.on(WS_EVENTS.STAFF_REVOKED, revoque);
		rejoindre();

		return () => {
			annule = true;
			clearTimeout(nouvelEssai);
			socket.off('connect', rejoindre);
			socket.off('disconnect', deconnexion);
			socket.off('connect_error', deconnexion);
			socket.off(WS_EVENTS.STAFF_REVOKED, revoque);
			socket.emit(WS_EVENTS.STAFF_LEAVE, {casinoId});
			setErreur(null);
		};
	}, [casinoId, actif, connect]);

	return erreur;
}
