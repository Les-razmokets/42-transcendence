import type { MyPayment, PaymentStatus } from "@transcendence/shared";

export type ResumeReservation = {
    id: string;
    casino: string;
    date: string;
    place: string;
    reference: string;
    montant: string;
}

export function referenceReservation(id: string): string {
    return `FLR-${id.slice(0, 8).toUpperCase()}`;
}

//paiement réussi
const PAYES: PaymentStatus[] = ['SUCCEEDED', 'REFUNDED'];


export function trierReservations(paiements: MyPayment[], maintenant: Date) {
    const aVenir: MyPayment[] = [];
    const passees: MyPayment[] = [];

    for (const p of paiements) {
        if (!PAYES.includes(p.status))
            continue;
        const futur = p.reservation.status === 'CONFIRMED' && new Date(p.reservation.arrivalAt) > maintenant;
        if (futur)
            aVenir.push(p);
        else
            passees.push(p);
    }

    aVenir.sort((a, b) => a.reservation.arrivalAt.localeCompare(b.reservation.arrivalAt));
    passees.sort((a, b) => b.reservation.arrivalAt.localeCompare(a.reservation.arrivalAt));
    
    return {aVenir, passees};
}
