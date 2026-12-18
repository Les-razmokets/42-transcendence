import type { Table } from '@transcendence/shared';

type Place = Table['seats'][number];

//la place est libre si personne n'y est assis et si aucune reservation du jour la bloque
export function estLibre(place: Place): boolean {
    return place.status === 'FREE' && !place.reserved;
}