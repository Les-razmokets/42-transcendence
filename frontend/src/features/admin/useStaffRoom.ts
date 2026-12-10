import { useEffect, useState } from 'react';
import { WS_EVENTS, type StaffRevokedPayload, type WsErrorCode } from '@transcendence/shared';
import { socket } from '@/lib/socket';
import { useSession } from '@/lib/session/contexte';

export type ErreurTempsReel = WsErrorCode | 'TIMEOUT';

export function useStaffRoom(casinoId: string, actif: boolean): ErreurTempsReel | null {
	const { connect } = useSession();
	const [erreur, setErreur] = useState<ErreurTempsReel | null>(null);

	useEffect(() => {
		if (!actif)
			return;
		let annule = false;

		async function rejoindre() {
			try {
				const ack = await socket.timeout(5000).emitWithAck(WS_EVENTS.STAFF_JOIN, {casinoId});
				if (annule)
					return;
				if (ack.ok)
					setErreur(null);
				else {
					setErreur(ack.code);
					if (ack.code === 'NOT_FOUND')
						connect().catch(() => {});
				}
			}
			catch {
				if (!annule)
					setErreur('TIMEOUT');
			}
		}

		function revoque(payload: StaffRevokedPayload) {
			if (payload.casinoId !== casinoId)
				return;
			setErreur('NOT_FOUND');
			connect().catch(() => {});
		}

		socket.on('connect', rejoindre);
		socket.on(WS_EVENTS.STAFF_REVOKED, revoque);
		if (socket.connected)
			rejoindre();

		return () => {
			annule = true;
			socket.off('connect', rejoindre);
			socket.off(WS_EVENTS.STAFF_REVOKED, revoque);
			socket.emit(WS_EVENTS.STAFF_LEAVE, {casinoId});
			setErreur(null);
		};
	}, [casinoId, actif, connect]);

	return erreur;
}
