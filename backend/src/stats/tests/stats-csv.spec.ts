import { describe, expect, it } from '@jest/globals';
import { statsCsv } from '../utils/stats-csv';

describe('statsCsv', () => {
  it('header, then one line per day, separated by CRLF', () => {
    const csv = statsCsv([
      { day: '2026-11-02', reservations: 1, collected: 50000, refunded: 20000 },
      { day: '2026-11-03', reservations: 0, collected: 0, refunded: 0 },
    ]);

    expect(csv).toBe(
      'day,reservations,collected,refunded\r\n' +
        '2026-11-02,1,50000,20000\r\n' +
        '2026-11-03,0,0,0',
    );
  });
});
