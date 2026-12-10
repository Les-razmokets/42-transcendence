import { io, type Socket } from 'socket.io-client';
import type { WsClientToServerEvents, WsServerToClientEvents } from '@transcendence/shared';

//une connexion websocket pour toute l'app
export const socket: Socket<WsServerToClientEvents, WsClientToServerEvents> = io({
	autoConnect: false,
	withCredentials: true,
	transports: ['websocket'],
});
