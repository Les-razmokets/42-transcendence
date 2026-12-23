import { ApiError } from '@/lib/api';

// code d'erreur du back -> cle de traduction du message
export function cleErreurStats(err: unknown): string {
	if (!(err instanceof ApiError))
		return 'admin.ecranStats.erreurServeur';
	switch (err.status) {
		case 400: return 'admin.ecranStats.erreurPeriode';          // du > au, ou plus de 92 jours
		case 401: return 'admin.ecranStats.erreurSession';          // session expiree
		case 404: return 'admin.ecranStats.erreurIntrouvable';      // table ou casino inconnu
		case 429: return 'admin.ecranStats.erreurTropDeTentatives';
		default: return 'admin.ecranStats.erreurServeur';
	}
}

// meme chose pour l'export, avec un message general qui parle de l'export
export function cleErreurExport(err: unknown): string {
	const cle = cleErreurStats(err);
	return cle === 'admin.ecranStats.erreurServeur' ? 'admin.ecranStats.erreurExport' : cle;
}
