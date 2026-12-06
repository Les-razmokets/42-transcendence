import type { Table } from '@transcendence/shared';


const VARIANTES: Record<Table['variant'], string> = {
    TEXAS_HOLDEM: 'NLH',
    OMAHA: 'PLO',
};

const prixCHF = new Intl.NumberFormat('fr-CH', {
    style: 'currency',
    currency: 'CHF',
    maximumFractionDigits: 0,
});

export function formaterBlinde(centimes: number): string {
    return String(centimes / 100);
}

export function formaterPrix(centimes: number): string {
    return prixCHF.format(centimes / 100);
}

export function formaterVariante(table: Table): string {
    return VARIANTES[table.variant];
}

export function formaterBlindes(table: Table): string {
    return `${formaterBlinde(table.smallBlind)}/${formaterBlinde(table.bigBlind)}`;
}

export function formaterJeu(table: Table): string {
    return `${formaterVariante(table)} ${formaterBlindes(table)}`;
}

const heure = new Intl.DateTimeFormat('fr-CH', { hour: '2-digit', minute: '2-digit'});

export function formaterHeure(date: Date): string {
    return heure.format(date);
}