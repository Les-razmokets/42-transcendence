import { ApiError } from "@/lib/api";

export type ActionUtilisateur = 'modification' | 'suppression';

const CONFLITS: Record<ActionUtilisateur, string> = {
	modification: 'admin.ecranUtilisateurs.erreurPropreRole',
	suppression: 'admin.ecranUtilisateurs.erreurSuppression',
};

// code d'erreur du back -> cle de traduction du message (409 depend de l'action)
export function cleErreurUtilisateur(err: unknown, action: ActionUtilisateur) {
	if (!(err instanceof ApiError))
		return 'admin.ecranUtilisateurs.erreurServeur';
	switch (err.status) {
		case 400: return 'admin.ecranUtilisateurs.erreurInvalide';
		case 403: return 'admin.ecranUtilisateurs.erreurInterdit';
		case 404: return 'admin.ecranUtilisateurs.erreurIntrouvable';
		case 409: return CONFLITS[action];
		case 429: return 'admin.ecranUtilisateurs.erreurTropDeTentatives';
		default: return 'admin.ecranUtilisateurs.erreurServeur';
	}
}


