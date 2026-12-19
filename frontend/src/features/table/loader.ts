import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino, getMyReservations } from './api';

export async function loadTable({ params }: LoaderFunctionArgs) {
    const {casinoId = '', tableId = ''} = params;
    try {
        const [table, casino, reservation] = await Promise.all([
            getTable(casinoId, tableId),
            getCasino(casinoId),
            getMyReservations().catch(() => []),
        ]);
        //resa en attende de paiement : apres un rechargement, le joueur doit pouvoir reprendre
        const enAttente = reservation.find((r) => r.status === 'PENDING_PAYMENT') ?? null;
        return {table, casino, enAttente};
    } catch {
        return null;
    }
}
