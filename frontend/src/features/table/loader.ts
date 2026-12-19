import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino, getMyReservations } from './api';
import { recupererSession } from '@/lib/session/api';
import { ApiError } from '@/lib/api';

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
        const session = await recupererSession();
        if (session === null)
            return null;
        const [table, casino] = await Promise.all([getTable(casinoId, tableId), getCasino(casinoId)]);
        return { table, casino };
    } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 400))
            return 'introuvable';
        return null;
    }
}
