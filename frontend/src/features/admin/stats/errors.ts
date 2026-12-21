import { ApiError } from "@/lib/api";

export function cleErreurStats(err: unknown): string {
	if (!(err instanceof ApiError))
		return 'admin.ecranStats.erreurServeur';
	switch (err.status) {
		case 400: return 'admin.ecranStats.erreurPeriode';
		case 404: return 'admin.ecranStats.erreurIntrouvable';
		case 429: return 'admin.ecranStats.erreurTropDeTentatives';
		default: return 'admin.ecranStats.erreurServeur';
	}
}
