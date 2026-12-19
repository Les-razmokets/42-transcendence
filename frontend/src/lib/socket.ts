import { io, type Socket } from 'socket.io-client';
import type { WsClientToServerEvents, WsServerToClientEvents, WsErrorCode } from '@transcendence/shared';

//une connexion websocket pour toute l'app
export const socket: Socket<WsServerToClientEvents, WsClientToServerEvents> = io({
	autoConnect: false,
	withCredentials: true,
	transports: ['websocket'],
	//quand on quitte la page (redirection TWINT p. ex) on ferme la socket en silence
	//sinon firefox signale un disconnect -> erreur connexion perdue.
	closeOnBeforeunload: true,
});

export type ErreurTempsReel = WsErrorCode | 'TIMEOUT' | 'DECONNECTE';
