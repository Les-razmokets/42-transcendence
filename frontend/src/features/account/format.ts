//temporaire en attendant le back

export function referenceReservation(id: string): string {
    return `FLR-${id.slice(0, 8).toUpperCase()}`;
}