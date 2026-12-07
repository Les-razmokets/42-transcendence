import { describe, expect, it } from 'vitest';
import type { Table } from '@transcendence/shared';
import { tables } from '@/lib/mocks/lobby';
import { formaterBlinde, formaterJeu, formaterPrix } from './format';

// Intl (fr-CH) met une espace insécable entre le montant et « CHF »
const NBSP = ' ';

// Part d'une table du mock (NLH, blindes 1/2 francs) et remplace seulement ce qui intéresse le test
function table(modifs: Partial<Table> = {}): Table {
  return { ...tables[0], ...modifs };
}

describe('formaterBlinde', () => {
  it('affiche les francs tels quels, sans unité', () => {
    expect(formaterBlinde(2)).toBe('2');
    expect(formaterBlinde(10)).toBe('10');
  });
});

describe('formaterPrix', () => {
  it('affiche des francs suisses à partir de centimes', () => {
    expect(formaterPrix(20000)).toBe(`200${NBSP}CHF`);
  });

  it('sépare les milliers avec une apostrophe (usage suisse)', () => {
    expect(formaterPrix(450000)).toBe(`4'500${NBSP}CHF`);
  });

  it('n’affiche pas de centimes', () => {
    expect(formaterPrix(19999)).toBe(`200${NBSP}CHF`);
  });

  it('affiche 0 CHF pour un montant nul', () => {
    expect(formaterPrix(0)).toBe(`0${NBSP}CHF`);
  });
});

describe('formaterJeu', () => {
  it('affiche la variante et les blindes en francs', () => {
    expect(formaterJeu(table())).toBe('NLH 1/2');
  });

  it('affiche PLO pour une table Omaha', () => {
    expect(formaterJeu(table({ variant: 'OMAHA' }))).toBe('PLO 1/2');
  });

  it('affiche des blindes plus grosses sans conversion', () => {
    expect(formaterJeu(table({ smallBlind: 5, bigBlind: 10 }))).toBe('NLH 5/10');
  });
});
