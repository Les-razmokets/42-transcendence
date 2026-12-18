import type { Table } from "@transcendence/shared";
import type { EtatChaise } from "@/design-system/composites/CarteTable";
import type { TFunction } from "i18next";
import { formaterBlindes, formaterJeu, formaterPrix, formaterVariante } from "@/lib/format";


export function toPlaces(table: Table): EtatChaise[] {
    return table.seats.map((s) => (isSeatFree(s) ? 'libre' : 'occupee'));
}

export function details(table: Table, t: TFunction): string {
    const libres = table.seats.filter((s) => isSeatFree(s)).length;
    const dispo = libres === 0
        ? t('lobby.complete')
        : t('lobby.placesLibres', { count: libres });
    const block = [formaterJeu(table), dispo];
    if (table.moneyOnTable > 0)
        block.push(t('lobby.enJeu', { montant: formaterPrix(table.moneyOnTable) }));

    return block.join(' · ');
}


export type Filtres = {
    casino: string | null;
    jeu: string | null;
    blindes: string | null;
}

export const AUCUN_FILTRE: Filtres = { casino: null, jeu: null, blindes: null};

function sansDoublon(valeurs: string[]): string[] {
    return [...new Set(valeurs)];
}

export function optionsFiltres(tables: Table[], casinos: Map<string, string>) {
    const parBlindes = [...tables].sort((a, b) => a.bigBlind - b.bigBlind || a.smallBlind - b.smallBlind);
    const nomsCasinos = tables
        .map((table) => casinos.get(table.casinoId))
        .filter((nom): nom is string => nom !== undefined);

    return {
        casino: sansDoublon(nomsCasinos).sort((a, b) => a.localeCompare(b, 'fr')),
        jeu: sansDoublon(tables.map(formaterVariante)).sort(),
        blindes: sansDoublon(parBlindes.map(formaterBlindes)),
    };
}

export function filtrerTables(tables: Table[], casinos: Map<string, string>, filtres: Filtres): Table[] {
    return tables.filter((table) =>
        (filtres.casino === null || casinos.get(table.casinoId) === filtres.casino)
        && (filtres.jeu === null || formaterVariante(table) === filtres.jeu)
        && (filtres.blindes === null || formaterBlindes(table) === filtres.blindes)
    );
}

export function isSeatFree(seat: Table['seats'][number]): boolean {
    return seat.status === 'FREE' && !seat.reserved;
}