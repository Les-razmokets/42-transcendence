import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino, getMyReservations } from './api';
import { recupererSession } from '@/lib/session/api';
import { ApiError } from '@/lib/api';
import { chargerScene } from '@/three';
import { peutReserver } from '@/lib/session/droit';

//charge tout ce qu'il faut avant d'afficher la page table
export async function loadTable({ params }: LoaderFunctionArgs) {
    const {casinoId = '', tableId = ''} = params;
    try {
        //pas de hook ici donc on redemande la session au serveur
        const session = await recupererSession();
        if (session === null)
            return null;
        //tout en parallele, les reservations seulement si le joueur peut reserver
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
        //404 ou 400 = table introuvable, sinon null = erreur de chargement
        if (error instanceof ApiError && (error.status === 404 || error.status === 400))
            return 'introuvable';
        return null;
    }
}
