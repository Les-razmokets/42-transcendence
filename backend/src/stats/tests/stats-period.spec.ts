import { describe, expect, it } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { statsPeriod } from '../utils/stats-period';

// 13:00 in Paris: the casino day is the calendar day.
const NOW = new Date('2026-12-14T12:00:00Z');

describe('statsPeriod', () => {
  describe('default values', () => {
    it('no filter -> the last 30 casino days, today included', () => {
      const { start, end, days } = statsPeriod({}, NOW);

      expect(days).toHaveLength(30);
      expect(days[0]).toBe('2026-11-15');
      expect(days.at(-1)).toBe('2026-12-14');
      expect(start).toEqual(new Date('2026-11-15T04:00:00Z'));
      expect(end).toEqual(new Date('2026-12-15T04:00:00Z'));
    });

    it('at 2 am in Paris, today is still the previous casino day', () => {
      const { days } = statsPeriod({}, new Date('2026-12-14T01:00:00Z'));

      expect(days.at(-1)).toBe('2026-12-13');
    });

    it('only `to` -> the 30 days ending on it', () => {
      const { days } = statsPeriod({ to: '2026-03-31' }, NOW);

      expect(days).toHaveLength(30);
      expect(days[0]).toBe('2026-03-02');
      expect(days.at(-1)).toBe('2026-03-31');
    });

    it('only `from` -> up to today', () => {
      const { days } = statsPeriod({ from: '2026-12-12' }, NOW);

      expect(days).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
    });
  });

  describe('bounds', () => {
    it('accepts a single day: 05:00 Paris to 05:00 the next day', () => {
      expect(
        statsPeriod({ from: '2026-12-04', to: '2026-12-04' }, NOW),
      ).toEqual({
        start: new Date('2026-12-04T04:00:00Z'),
        end: new Date('2026-12-05T04:00:00Z'),
        days: ['2026-12-04'],
      });
    });

    it.each([
      {
        change: 'spring',
        from: '2026-03-28',
        to: '2026-03-30',
        days: ['2026-03-28', '2026-03-29', '2026-03-30'],
        start: '2026-03-28T04:00:00Z',
        end: '2026-03-31T03:00:00Z',
      },
      {
        change: 'autumn',
        from: '2026-10-24',
        to: '2026-10-26',
        days: ['2026-10-24', '2026-10-25', '2026-10-26'],
        start: '2026-10-24T03:00:00Z',
        end: '2026-10-27T04:00:00Z',
      },
    ])(
      '$change clock change: no day skipped or repeated',
      ({ from, to, days, start, end }) => {
        expect(statsPeriod({ from, to }, NOW)).toEqual({
          start: new Date(start),
          end: new Date(end),
          days,
        });
      },
    );

    // The day after is in year 10000, which is not a valid YYYY-MM-DD.
    it('accepts the last day of year 9999', () => {
      const { days } = statsPeriod(
        { from: '9999-12-31', to: '9999-12-31' },
        NOW,
      );

      expect(days).toEqual(['9999-12-31']);
    });
  });

  describe('400', () => {
    it('`from` after `to`', () => {
      expect(() =>
        statsPeriod({ from: '2026-12-05', to: '2026-12-04' }, NOW),
      ).toThrow(BadRequestException);
    });

    it('`from` in the future without `to`', () => {
      expect(() => statsPeriod({ from: '2026-12-15' }, NOW)).toThrow(
        BadRequestException,
      );
    });

    it('92 days are accepted, 93 are not', () => {
      const to = '2026-12-14';

      expect(statsPeriod({ from: '2026-09-14', to }, NOW).days).toHaveLength(
        92,
      );
      expect(() => statsPeriod({ from: '2026-09-13', to }, NOW)).toThrow(
        BadRequestException,
      );
    });

    it('a very old `from`', () => {
      expect(() => statsPeriod({ from: '0001-01-01' }, NOW)).toThrow(
        BadRequestException,
      );
    });
  });
});
