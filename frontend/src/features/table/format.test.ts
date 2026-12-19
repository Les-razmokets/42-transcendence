import { describe, expect, it } from 'vitest';
import type { Table } from '@transcendence/shared';
import { librePourMoi, placesTable } from './format';

const seat = (seatNumber: number, status: 'FREE' | 'OCCUPIED', reserved = false) => ({ id: `s${seatNumber}`, seatNumber, status, reserved });

const table = (seats: Table['seats']): Table => ({
    id: 't1', casinoId: 'c1', name: 'Table 1', smallBlind: 1, bigBlind: 2,
    maxSeats: seats.length, status: 'OPEN', moneyOnTable: 0, seats, variant: 'TEXAS_HOLDEM',
});

describe('placesTable', () => {
    it('place chaque siège selon son seatNumber, pas selon sa position dans la liste', () => {
        const places = placesTable(table([seat(3, 'FREE'), seat(1, 'OCCUPIED')]), null);
        expect(places[0]).toBe('occupee');
        expect(places[2]).toBe('libre');
    });

    it('affiche comme occupées les places qui n’existent pas (Omaha : 8 sièges)', () => {
        const huit = Array.from({ length: 8 }, (_, i) => seat(i + 1, 'FREE'));
        const places = placesTable(table(huit), null);
        expect(places).toHaveLength(9);
        expect(places[8]).toBe('occupee');
    });

    it('marque la place choisie si elle est libre', () => {
        expect(placesTable(table([seat(5, 'FREE')]), 4)[4]).toBe('selection');
    });

    it('ignore un choix sur une place occupée', () => {
        expect(placesTable(table([seat(5, 'OCCUPIED')]), 4)[4]).toBe('occupee');
    });

    it('une place réservée par un autre joueur est occupee', () => {
        expect(placesTable(table([seat(5, 'FREE', true)]), null)[4]).toBe('occupee');
    });

    it('ignore un choix sur une place réservée par un autre', () => {
        expect(placesTable(table([seat(5, 'FREE', true)]), 4)[4]).toBe('occupee');
    });

    it('ma propre réservation en attente reste libre pour moi, et sélectionnable', () => {
        expect(placesTable(table([seat(5, 'FREE', true)]), null, 's5')[4]).toBe('libre');
        expect(placesTable(table([seat(5, 'FREE', true)]), 4, 's5')[4]).toBe('selection');
    });
});

describe('librePourMoi', () => {
    it('libre : ni occupée ni réservée', () => {
        expect(librePourMoi(seat(1, 'FREE'), null)).toBe(true);
    });

    it('réservée par un autre : pas libre', () => {
        expect(librePourMoi(seat(1, 'FREE', true), null)).toBe(false);
        expect(librePourMoi(seat(1, 'FREE', true), 's2')).toBe(false);
    });

    it('réservée par moi (ma place en attente) : libre pour moi', () => {
        expect(librePourMoi(seat(1, 'FREE', true), 's1')).toBe(true);
    });

    it('quelqu’un est assis : jamais libre, même si c’est ma place en attente', () => {
        expect(librePourMoi(seat(1, 'OCCUPIED'), 's1')).toBe(false);
        expect(librePourMoi(seat(1, 'OCCUPIED', true), 's1')).toBe(false);
    });
});
