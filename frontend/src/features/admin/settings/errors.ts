import { ApiError } from "@/lib/api";

const MESSAGES: Partial<Record<number, string>> = {
	400: 'admin.reglagesCasino.erreurDonnees',
	403: 'admin.reglagesCasino.erreurInterdit',
	404: 'admin.reglagesCasino.erreurIntrouvable',
	409: 'admin.reglagesCasino.erreurConflit',
	429: 'admin.reglagesCasino.erreurTropDeTentatives',
};

// code d'erreur du back -> cle de traduction du message
export function cleErreurCasino(err: unknown): string {
	if (!(err instanceof ApiError))
		return 'admin.reglagesCasino.erreurServeur';
	return MESSAGES[err.status] ?? 'admin.reglagesCasino.erreurServeur';
}
