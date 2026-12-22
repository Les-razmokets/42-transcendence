export const CASINO_TIME_ZONE = 'Europe/Paris';
export const CASINO_CLOSING_HOUR = 5;
export const CASINO_OPENING_HOUR = 8;

const parisFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: CASINO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: 'numeric',
  hourCycle: 'h23',
});

// Renvoie la journée casino (YYYY-MM-DD) d'une date, à l'heure de Paris. Avant
// 5h du matin, on compte encore dans la journée de la veille.
export function casinoDay(date: Date): string {
  const { year, month, day, hour } = parisParts(date);
  const casinoDate = hour < CASINO_CLOSING_HOUR ? day - 1 : day;
  return new Date(Date.UTC(year, month - 1, casinoDate))
    .toISOString()
    .slice(0, 10);
}
// Instant at which the casino day `day` (YYYY-MM-DD) starts: 05:00 in Paris.
// offsetDays shifts the day first (1 = start of the next day = end of `day`).
export function casinoDayStart(day: string, offsetDays = 0): Date {
  const [year, month, date] = day.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, date + offsetDays, CASINO_CLOSING_HOUR);
  // 05:00 UTC is 06:00 or 07:00 in Paris, same day, never across a DST switch
  const parisOffsetHours = parisParts(new Date(utc)).hour - CASINO_CLOSING_HOUR;
  return new Date(utc - parisOffsetHours * 60 * 60 * 1000);
}

// Indique si la date tombe pendant la fermeture des casinos (5h-8h, heure de
// Paris).
export function isCasinoClosed(date: Date): boolean {
  const { hour } = parisParts(date);
  return CASINO_CLOSING_HOUR <= hour && hour < CASINO_OPENING_HOUR;
}

// Découpe une date en année, mois, jour et heure de Paris.
function parisParts(date: Date) {
  const parts = parisFormatter.formatToParts(date);
  // Extrait une des parties de la date sous forme de nombre.
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
  };
}
