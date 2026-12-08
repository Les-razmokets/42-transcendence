import type { LoaderFunctionArgs } from 'react-router';
import { getTable, getCasino } from './api';

export async function loadTable({ params }: LoaderFunctionArgs) {
    const {casinoId = '', tableId = ''} = params;
    try {
        const [table, casino] = await Promise.all([getTable(casinoId, tableId), getCasino(casinoId)]);
        return { table, casino };
    } catch {
        return null;
    }
}
