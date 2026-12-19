import type { Table } from '@transcendence/shared';


//la place est libre si personne n'y est assis et si aucune reservation du jour la bloque
export function isSeatFree(seat: Table['seats'][number]): boolean {
    return seat.status === 'FREE' && !seat.reserved;
}