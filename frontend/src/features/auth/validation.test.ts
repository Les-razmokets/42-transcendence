import { describe, it, expect } from 'vitest';
import { estMajeur, isEmail, isValideDate, NOM_MAX_LEN } from './validation';

describe('isEmail', () => {
  it.each(['dusan@exemple.ch', 'a.b-c@sous.domaine.com', '  dusan@exemple.ch  '])('accepte %s', (email) => {
    expect(isEmail(email)).toBe(true);
  });

  it.each(['', 'dusan', 'dusan@', '@exemple.ch', 'a@b', 'du san@exemple.ch'])('refuse « %s »', (email) => {
    expect(isEmail(email)).toBe(false);
  });
});

describe('isValideDate', () => {
  it('accepte le 1er janvier 1900 et après', () => {
    expect(isValideDate('1900-01-01')).toBe(true);
    expect(isValideDate('1990-06-15')).toBe(true);
  });

  it('refuse une date avant 1900', () => {
    expect(isValideDate('1899-12-31')).toBe(false);
    expect(isValideDate('0001-01-01')).toBe(false);
  });
});

describe('estMajeur', () => {
  it('accepte une personne de plus de 18 ans', () => {
    expect(estMajeur('2000-01-01')).toBe(true);
  });

  it("refuse une personne de moins de 18 ans", () => {
    expect(estMajeur(`${new Date().getFullYear() - 10}-01-01`)).toBe(false);
  });
});

it('garde la même limite que le back pour le prénom et le nom', () => {
  expect(NOM_MAX_LEN).toBe(50);
});
