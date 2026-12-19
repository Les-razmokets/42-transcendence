import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino } from './api';
import { recupererSession } from '@/lib/session/api';
import { ApiError } from '@/lib/api';

export async function loadTable({ params }: LoaderFunctionArgs) {
    const {casinoId = '', tableId = ''} = params;
    try {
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
