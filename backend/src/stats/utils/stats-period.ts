import { BadRequestException } from '@nestjs/common';
import { casinoDay, casinoDayStart } from '../../reservations/casino-day';

const DEFAULT_DAYS = 30;
const MAX_DAYS = 92;

// Décale une journée casino de `offset` jours.
const shiftDay = (day: string, offset: number) =>
  casinoDay(casinoDayStart(day, offset));

// Calcule les bornes et la liste des jours de la période demandée, 30 jours par
// défaut. Refuse (400) une période inversée ou de plus de 92 jours.
export function statsPeriod(
  query: { from?: string; to?: string },
  now = new Date(),
) {
  const to = query.to ?? casinoDay(now);
  const from = query.from ?? shiftDay(to, -(DEFAULT_DAYS - 1));

  if (from > to) {
    throw new BadRequestException('"from" must be before or equal to "to"');
  }

  const days: string[] = [];
  for (let day = from; ; day = shiftDay(day, 1)) {
    days.push(day);
    if (days.length > MAX_DAYS)
      throw new BadRequestException(`Period cannot exceed ${MAX_DAYS} days`);
    if (day === to) break;
  }

  const start = casinoDayStart(from, 0);
  const end = casinoDayStart(to, 1);

  return { start, end, days };
}
