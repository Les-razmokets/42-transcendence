import { ApiError } from '@/lib/api';

export function cleErreurTable(err: unknown): string {
	if (!(err instanceof ApiError))
		return 'admin.ecranTables.erreurServeur';
	switch (err.status) {
		case 400:
			return 'admin.ecranTables.erreurDonnees';
		case 403:
			return 'admin.ecranTables.erreurInterdit';
		case 404:
			return 'admin.ecranTables.erreurIntrouvable';
		case 409:
			return 'admin.ecranTables.erreurConflit';
		case 429:
			return 'admin.ecranTables.erreurTropDeTentatives';
		default:
			return 'admin.ecranTables.erreurServeur';
	}
}

export function cleErreurCreation(err: unknown): string {
	if (err instanceof ApiError && (err.status === 404 || err.status === 409))
	  return 'admin.ecranTables.erreurServeur';
	return cleErreurTable(err);
}
