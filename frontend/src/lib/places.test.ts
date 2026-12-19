import { describe, it, expect } from 'vitest';
import { isSeatFree } from './places';

const place = (status: 'FREE' | 'OCCUPIED', reserved: boolean) => ({ id: 's1', seatNumber: 1, status, reserved });

describe('isSeatFree', () => {
  it('libre : personne assis et aucune reservation', () => {
    expect(isSeatFree(place('FREE', false))).toBe(true);
  });

  it('pas libre : reservee pour aujourd’hui, meme si personne n’est encore assis', () => {
    expect(isSeatFree(place('FREE', true))).toBe(false);
  });

  it('pas libre : quelqu’un est assis', () => {
    expect(isSeatFree(place('OCCUPIED', false))).toBe(false);
    expect(isSeatFree(place('OCCUPIED', true))).toBe(false);
  });
});
