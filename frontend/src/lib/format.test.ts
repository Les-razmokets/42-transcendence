import { describe, expect, it } from 'vitest';
import type { Table } from '@transcendence/shared';
import { tables } from '@/lib/mocks/lobby';
import { formaterBlindes, formaterFrancs, formaterJeu, formaterPrix } from './format';

// Intl (fr-CH) met une espace insécable entre le montant et « CHF »
const NBSP = ' ';

// Part d'une table du mock (NLH, blindes 1/2 en francs) et remplace seulement ce qui intéresse le test
function table(modifs: Partial<Table> = {}): Table {
  return { ...tables[0], ...modifs };
}

describe('formaterFrancs', () => {
  it('convertit un montant en centimes en francs, sans unité', () => {
    expect(formaterFrancs(20000)).toBe('200');
    expect(formaterFrancs(1000)).toBe('10');
  });

  it('garde les décimales quand le montant n’est pas un franc entier', () => {
    expect(formaterFrancs(50)).toBe('0.5');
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

describe('formaterBlindes', () => {
  it('affiche les blindes telles quelles : elles sont déjà en francs', () => {
    expect(formaterBlindes(table())).toBe('1/2');
    expect(formaterBlindes(table({ smallBlind: 5, bigBlind: 10 }))).toBe('5/10');
  });
});

describe('formaterJeu', () => {
  it('affiche la variante et les blindes', () => {
    expect(formaterJeu(table())).toBe('NLH 1/2');
  });

  it('affiche PLO pour une table Omaha', () => {
    expect(formaterJeu(table({ variant: 'OMAHA' }))).toBe('PLO 1/2');
  });
});
