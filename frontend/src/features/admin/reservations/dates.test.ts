import { describe, it, expect } from 'vitest';
import { arriveePassee, formaterHeure, jourCasino } from './dates';

describe('formaterHeure', () => {
  it("affiche l'heure de Suisse en hiver (UTC+1)", () => {
    expect(formaterHeure('2026-12-07T20:30:00.000Z')).toBe('21:30');
  });

  it("affiche l'heure de Suisse en ete (UTC+2)", () => {
    expect(formaterHeure('2026-07-07T19:30:00.000Z')).toBe('21:30');
  });

  it('met les heures sur deux chiffres', () => {
    expect(formaterHeure('2026-12-07T08:05:00.000Z')).toBe('09:05');
  });
});

describe('jourCasino', () => {
  it('le soir: le jour meme', () => {
    expect(jourCasino(new Date('2026-12-07T20:00:00Z'))).toBe('2026-12-07'); // 21h
  });

  it('avant 5h du matin: encore la journee de la veille', () => {
    expect(jourCasino(new Date('2026-12-08T02:00:00Z'))).toBe('2026-12-07'); // 3h
  });

  it('a partir de 5h: la nouvelle journee', () => {
    expect(jourCasino(new Date('2026-12-08T04:30:00Z'))).toBe('2026-12-08'); // 5h30
  });

  it('change de journee exactement a 5h, en hiver (UTC+1)', () => {
    expect(jourCasino(new Date('2026-12-08T03:59:59Z'))).toBe('2026-12-07'); // 4h59:59
    expect(jourCasino(new Date('2026-12-08T04:00:00Z'))).toBe('2026-12-08'); // 5h00
  });

  it('change de journee exactement a 5h, en ete (UTC+2)', () => {
    expect(jourCasino(new Date('2026-07-08T02:59:59Z'))).toBe('2026-07-07'); // 4h59:59
    expect(jourCasino(new Date('2026-07-08T03:00:00Z'))).toBe('2026-07-08'); // 5h00
  });

  it('change de mois et d annee correctement', () => {
    expect(jourCasino(new Date('2026-12-01T01:00:00Z'))).toBe('2026-11-30'); // 1er dec, 2h
    expect(jourCasino(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12-31'); // 1er janv, 3h
  });
});

describe('arriveePassee', () => {
  const arrivee = '2026-12-07T20:30:00.000Z';

  it("fausse avant l'heure d'arrivee", () => {
    expect(arriveePassee(arrivee, new Date('2026-12-07T20:29:00Z'))).toBe(false);
  });

  it("vraie a l'heure d'arrivee et apres", () => {
    expect(arriveePassee(arrivee, new Date('2026-12-07T20:30:00Z'))).toBe(true);
    expect(arriveePassee(arrivee, new Date('2026-12-07T23:00:00Z'))).toBe(true);
  });
});
