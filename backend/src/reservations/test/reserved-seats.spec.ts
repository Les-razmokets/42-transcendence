import { Prisma } from '../../generated/prisma/client';
import { ReservationStatus } from '../../generated/prisma/enums';
import { withReservedSeats } from '../utils/reserved-seats';

// Test unitaire : seul reservation.findMany est appelé, on le remplace par un mock.
// Dates en UTC (suffixe Z) ; l'heure de Paris est dans le commentaire.
describe('withReservedSeats', () => {
  const findMany = jest.fn();
  const db = {
    reservation: { findMany },
  } as unknown as Prisma.TransactionClient;

  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([]);
  });

  it('marque reserved les places renvoyées par la requête, les autres non', async () => {
    findMany.mockResolvedValue([{ seatId: 's2' }]);
    const tables = [
      { id: 't1', seats: [{ id: 's1' }, { id: 's2' }] },
      { id: 't2', seats: [{ id: 's3' }] },
    ];

    await expect(withReservedSeats(db, tables)).resolves.toEqual([
      {
        id: 't1',
        seats: [
          { id: 's1', reserved: false },
          { id: 's2', reserved: true },
        ],
      },
      { id: 't2', seats: [{ id: 's3', reserved: false }] },
    ]);
  });

  it('fait une seule requête pour toutes les places de toutes les tables', async () => {
    await withReservedSeats(db, [
      { seats: [{ id: 's1' }, { id: 's2' }] },
      { seats: [{ id: 's3' }] },
    ]);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ seatId: { in: ['s1', 's2', 's3'] } }),
        select: { seatId: true },
      }),
    );
  });

  it('ne compte que PENDING_PAYMENT et CONFIRMED (SEATED = place déjà OCCUPIED)', async () => {
    await withReservedSeats(db, [{ seats: [{ id: 's1' }] }]);

    const { where } = findMany.mock.calls[0][0];
    expect(where.status.in).toHaveLength(2);
    expect(where.status.in).toEqual(
      expect.arrayContaining([
        ReservationStatus.PENDING_PAYMENT,
        ReservationStatus.CONFIRMED,
      ]),
    );
  });

  it.each([
    // [titre, maintenant, début du jour casino, fin du jour casino]
    [
      'hiver, 21h00 → jour du 5 (05h00 le 5 → 05h00 le 6)',
      '2026-11-05T20:00Z',
      '2026-11-05T04:00Z',
      '2026-11-06T04:00Z',
    ],
    [
      'hiver, 02h00 → encore le jour de la veille',
      '2026-11-06T01:00Z',
      '2026-11-05T04:00Z',
      '2026-11-06T04:00Z',
    ],
    [
      'été, 21h00 → bornes à 03h00 UTC',
      '2026-07-10T19:00Z',
      '2026-07-10T03:00Z',
      '2026-07-11T03:00Z',
    ],
  ])(
    'filtre arrivalAt sur le jour casino en cours (%s)',
    async (_title, now, start, end) => {
      await withReservedSeats(db, [{ seats: [{ id: 's1' }] }], new Date(now));

      const { where } = findMany.mock.calls[0][0];
      expect(where.arrivalAt).toEqual({
        gte: new Date(start),
        lt: new Date(end),
      });
    },
  );

  it('sans aucune place : aucune requête, tables renvoyées telles quelles', async () => {
    await expect(
      withReservedSeats(db, [{ id: 't1', seats: [] }]),
    ).resolves.toEqual([{ id: 't1', seats: [] }]);
    await expect(withReservedSeats(db, [])).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('garde les autres champs des tables et des places', async () => {
    const tables = [
      {
        id: 't1',
        name: 'Table 1',
        seats: [{ id: 's1', seatNumber: 1, status: 'FREE' }],
      },
    ];

    const [table] = await withReservedSeats(db, tables);

    expect(table).toEqual({
      id: 't1',
      name: 'Table 1',
      seats: [{ id: 's1', seatNumber: 1, status: 'FREE', reserved: false }],
    });
  });
});
