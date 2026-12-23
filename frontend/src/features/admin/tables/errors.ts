import { ApiError } from '@/lib/api';

export type ActionTable = 'etat' | 'creation' | 'modification' | 'suppression' | 'place';

const GENERAUX: Partial<Record<number, string>> = {
	400: 'admin.ecranTables.erreurDonnees',
	403: 'admin.ecranTables.erreurInterdit',
	404: 'admin.ecranTables.erreurIntrouvable',
	409: 'admin.ecranTables.erreurConflit',
	429: 'admin.ecranTables.erreurTropDeTentatives',
};

const PARTICULIERS: Record<ActionTable, Partial<Record<number, string>>> = {
	etat: {},
	creation: {
		404: 'admin.ecranTables.erreurServeur',
		409: 'admin.ecranTables.erreurServeur',
	},
	modification: {
		409: 'admin.pageTable.erreurModification',
	},
	suppression: {
		409: 'admin.pageTable.erreurSuppression',
	},
	place: {
		409: 'admin.pageTable.erreurPlace',
	},
};

// code d'erreur du back -> cle de traduction ; le message propre a l'action passe avant le general
export function cleErreurTable(err: unknown, action: ActionTable): string {
	if (!(err instanceof ApiError))
			return 'admin.ecranTables.erreurServeur';
	return PARTICULIERS[action][err.status]
	?? GENERAUX[err.status]
	?? 'admin.ecranTables.erreurServeur';
}

