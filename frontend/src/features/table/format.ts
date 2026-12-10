import type { Table } from "@transcendence/shared";
import type { EtatChaise } from "@/three";

export const NOMBRE_PLACES = 9;

export function placesTable(table: Table, choisie: number | null): EtatChaise[] {
    //par défaut occupé
    const places = Array<EtatChaise>(NOMBRE_PLACES).fill('occupee');

    for (const seat of table.seats) {
        const index = seat.seatNumber - 1;
        if (index >= 0 && index < NOMBRE_PLACES && seat.status === 'FREE')
            places[index] = 'libre';
    }
    if (choisie !== null && places[choisie] === 'libre')
        places[choisie] = 'selection';

    return places;
}

const DEMI_HEURE = 30 * 60 * 1000;

export function creneauxArrivee(maintenant: Date): Date[] {
    const fin = new Date(maintenant);
    fin.setHours(5, 0, 0, 0);
    if (maintenant >= fin)
        fin.setDate(fin.getDate() + 1);
    const ouverture = new Date(fin);
    ouverture.setDate(ouverture.getDate() - 1);
    ouverture.setHours(8, 0, 0, 0);

    const depart = Math.max(maintenant.getTime() + 1, ouverture.getTime());
    const creneaux: Date[] = [];
    for (let t = Math.ceil(depart / DEMI_HEURE) * DEMI_HEURE; t < fin.getTime(); t += DEMI_HEURE)
        creneaux.push(new Date(t));
    return creneaux;
}