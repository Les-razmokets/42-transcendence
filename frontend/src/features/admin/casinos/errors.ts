import { ApiError} from '@/lib/api';

export type ActionCasino = 'creation' | 'suppression';

const CONFLITS: Record<ActionCasino, string> = {
	creation: 'admin.ecranCasinos.erreurDejaPris',
	suppression: 'admin.ecranCasinos.erreurSuppression',
};

// code d'erreur du back -> cle de traduction du message (409 depend de l'action)
export function cleErreurCasino(err: unknown, action: ActionCasino) {
	if (!(err instanceof ApiError))
		return 'admin.ecranCasinos.erreurServeur';
	switch (err.status) {
		case 400: return 'admin.ecranCasinos.erreurInvalide';
		case 403: return 'admin.ecranCasinos.erreurInterdit';
		case 404: return 'admin.ecranCasinos.erreurIntrouvable';
		case 409: return CONFLITS[action];
		case 429: return 'admin.ecranCasinos.erreurTropDeTentatives';
		default:  return 'admin.ecranCasinos.erreurServeur';
	}
}
