import { ApiError } from "@/lib/api";
import type { ActionReservation } from "./api";

const GENERAUX: Partial<Record<number, string>> = {
	400: 'admin.reservationsCasino.erreurDonnees',
	403: 'admin.reservationsCasino.erreurInterdit',
	404: 'admin.reservationsCasino.erreurIntrouvable',
	429: 'admin.reservationsCasino.erreurTropDeTentatives',
};

const CONFLITS: Record<ActionReservation, string> = {
	'seat': 'admin.reservationsCasino.erreurInstaller',
	'leave': 'admin.reservationsCasino.erreurDepart',
	'no-show': 'admin.reservationsCasino.erreurAbsent',
};

// code d'erreur du back -> cle de traduction du message (409 depend de l'action)
export function cleErreurReservation(err: unknown, action: ActionReservation) {
	if (!(err instanceof ApiError))
		return 'admin.reservationsCasino.erreurServeur';
	if (err.status === 409)
		return CONFLITS[action];
	return GENERAUX[err.status] ?? 'admin.reservationsCasino.erreurServeur';
}
