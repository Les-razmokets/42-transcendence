import type { Table } from '@transcendence/shared';
import i18n from './i18n.ts';

export function getLocale(): string {
    const locale = i18n.resolvedLanguage ?? 'en';
    return `${locale}-CH`;
}

const VARIANTES: Record<Table['variant'], string> = {
    TEXAS_HOLDEM: 'NLH',
    OMAHA: 'PLO',
};

export function formaterFrancs(centimes: number): string {
    return String(centimes / 100);
}

export function formaterPrix(centimes: number): string {
    const prixCHF = new Intl.NumberFormat(getLocale(), {
        style: 'currency',
        currency: 'CHF',
        maximumFractionDigits: 0,
    });
    return prixCHF.format(centimes / 100);
}

export function formaterVariante(table: Table): string {
    return VARIANTES[table.variant];
}

export function formaterBlindes(table: Table): string {
    return `${table.smallBlind}/${table.bigBlind}`;
}

export function formaterJeu(table: Table): string {
    return `${formaterVariante(table)} ${formaterBlindes(table)}`;
}

export function formaterHeure(date: Date): string {
    const heure = new Intl.DateTimeFormat(getLocale(), { hour: '2-digit', minute: '2-digit'});
    return heure.format(date);
}

export function formaterJour(date: Date): string {
    const jour = new Intl.DateTimeFormat(getLocale(), {weekday: 'short', day: 'numeric', month: 'short'});
    const texte = jour.format(date);
    return texte.charAt(0).toUpperCase() + texte.slice(1);
}
