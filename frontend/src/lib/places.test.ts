import { describe, it, expect } from 'vitest';
import { estLibre } from './places';

const place = (status: 'FREE' | 'OCCUPIED', reserved: boolean) => ({ id: 's1', seatNumber: 1, status, reserved });

describe('estLibre', () => {
  it('libre : personne assis et aucune reservation', () => {
    expect(estLibre(place('FREE', false))).toBe(true);
  });

  it('pas libre : reservee pour aujourd’hui, meme si personne n’est encore assis', () => {
    expect(estLibre(place('FREE', true))).toBe(false);
  });

  it('pas libre : quelqu’un est assis', () => {
    expect(estLibre(place('OCCUPIED', false))).toBe(false);
    expect(estLibre(place('OCCUPIED', true))).toBe(false);
  });
});
