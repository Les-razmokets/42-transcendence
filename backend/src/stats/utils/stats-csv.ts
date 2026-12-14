import type { CasinoStats } from '@transcendence/shared';

// transformer les statistiques d'un casino en fichier CSV.
export function statsCsv(byDay: CasinoStats['byDay']): string {
  return [
    'day,reservations,collected,refunded',
    ...byDay.map(({ day, reservations, collected, refunded }) =>
      [day, reservations, collected, refunded].join(','),
    ),
  ].join('\r\n');
}
