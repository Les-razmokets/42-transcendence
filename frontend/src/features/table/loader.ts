import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino, getMyReservations } from './api';
import { recupererSession } from '@/lib/session/api';
import { ApiError } from '@/lib/api';
import { chargerScene } from '@/three';
import { peutReserver } from '@/lib/session/droit';

export async function loadTable({ params }: LoaderFunctionArgs) {
    const {casinoId = '', tableId = ''} = params;
    try {
        const session = await recupererSession();
        if (session === null)
            return null;
        const [table, casino, reservations] = await Promise.all([
            getTable(casinoId, tableId),
            getCasino(casinoId),
            peutReserver(session) ? getMyReservations().catch(() => []) : [],
            chargerScene().catch(() => {}),
        ]);
        //resa en attente de paiement : apres un rechargement, le joueur doit pouvoir reprendre
        const enAttente = reservations.find((r) => r.status === 'PENDING_PAYMENT') ?? null;
        return { table, casino, enAttente };
    } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 400))
            return 'introuvable';
        return null;
    }
}
