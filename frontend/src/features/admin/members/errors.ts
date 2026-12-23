import { ApiError } from "@/lib/api";

// code d'erreur du back -> cle de traduction du message
export function cleErreur(err: unknown): string {
	if (!(err instanceof ApiError)) return 'admin.membres.erreurServeur';
	switch (err.status) {
		case 400: return 'admin.membres.erreurPseudoInvalide';
		case 403: return 'admin.membres.erreurInterdit';
		case 404: return 'admin.membres.erreurIntrouvable';
		case 409: return 'admin.membres.erreurDejaMembre';
		case 429: return 'admin.membres.erreurTropDeTentatives';
		default: return 'admin.membres.erreurServeur';
	}
}
