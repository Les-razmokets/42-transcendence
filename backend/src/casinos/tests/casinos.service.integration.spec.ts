import { ConflictException, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../../app.module';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import {
  PokerVariant,
  ReservationStatus,
  SeatStatus,
} from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { ReservationsService } from '../../reservations/reservations.service';
import { isCasinoClosed } from '../../reservations/casino-day';
import { CasinosService } from '../casinos.service';

// Test d'intégration : utilise la vraie base de dev (DATABASE_URL), jamais la prod.
describe('CasinosService.deleteCasino (intégration)', () => {
  let moduleRef: TestingModule;
  let service: CasinosService;
  let reservations: ReservationsService;
  let prisma: PrismaService;
  let userId: string;
  const casinoIds: string[] = [];
  const DAY_MS = 24 * 60 * 60 * 1000;

  // Préfixe unique par exécution, pour ne nettoyer que nos propres données
  const prefix = `c-${Date.now().toString(36)}`;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    service = moduleRef.get(CasinosService, { strict: false });
    reservations = moduleRef.get(ReservationsService, { strict: false });
    prisma = moduleRef.get(PrismaService, { strict: false });

    const user = await prisma.user.create({
      data: {
        email: `${prefix}@test.local`,
        pseudo: prefix,
        firstName: 'Test',
        lastName: 'Player',
        birthDate: new Date('1990-01-01'),
      },
    });
    userId = user.id;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.reservation.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    const inOurCasinos = { casinoId: { in: casinoIds } };
    await prisma.seat.deleteMany({ where: { table: inOurCasinos } });
    await prisma.pokerTable.deleteMany({ where: inOurCasinos });
    await prisma.casino.deleteMany({ where: { id: { in: casinoIds } } });
    await prisma.user.delete({ where: { id: userId } });
    await moduleRef.close();
  });

  // Un casino avec `tableCount` tables de 2 places
  async function newCasino(tableCount = 1) {
    const name = `${prefix}-${casinoIds.length}`;
    const casino = await prisma.casino.create({
      data: {
        name,
        city: 'Test',
        address: name,
        tables: {
          create: Array.from({ length: tableCount }, (_, i) => ({
            name: `${name}-t${i}`,
            variant: PokerVariant.TEXAS_HOLDEM,
            smallBlind: 1,
            bigBlind: 2,
            maxSeats: 2,
            seats: { create: [{ seatNumber: 1 }, { seatNumber: 2 }] },
          })),
        },
      },
      include: { tables: { include: { seats: true } } },
    });
    casinoIds.push(casino.id);
    return casino;
  }

  // Insère une réservation directement en base, par défaut dans deux jours.
  const reserve = (
    seatId: string,
    status: ReservationStatus,
    arrivalAt = new Date(Date.now() + 2 * DAY_MS),
  ) =>
    prisma.reservation.create({ data: { userId, seatId, status, arrivalAt } });

  // Espionne les événements émis par le service.
  const spyEmit = () =>
    jest.spyOn(moduleRef.get(EventEmitter2, { strict: false }), 'emit');

  // Relit la date de suppression du casino en base.
  const deletedAt = async (id: string) =>
    (await prisma.casino.findUniqueOrThrow({ where: { id } })).deletedAt;

  it('marque le casino et toutes ses tables comme supprimés', async () => {
    const casino = await newCasino(2);

    await service.deleteCasino(casino.id);

    expect(await deletedAt(casino.id)).not.toBeNull();
    const alive = await prisma.pokerTable.count({
      where: { casinoId: casino.id, deletedAt: null },
    });
    expect(alive).toBe(0);
  });

  it('ne touche pas aux autres casinos', async () => {
    const casino = await newCasino();
    const other = await newCasino();

    await service.deleteCasino(casino.id);

    expect(await deletedAt(other.id)).toBeNull();
    const alive = await prisma.pokerTable.count({
      where: { casinoId: other.id, deletedAt: null },
    });
    expect(alive).toBe(1);
  });

  it('supprime aussi un casino sans table', async () => {
    const casino = await newCasino(0);

    await service.deleteCasino(casino.id);

    expect(await deletedAt(casino.id)).not.toBeNull();
  });

  it('404 si le casino est inconnu ou déjà supprimé', async () => {
    const casino = await newCasino();
    await service.deleteCasino(casino.id);

    await expect(service.deleteCasino(casino.id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.deleteCasino('inconnu')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it.each([
    ReservationStatus.PENDING_PAYMENT,
    ReservationStatus.CONFIRMED,
    ReservationStatus.SEATED,
  ])('409 avec une réservation %s, rien ne change', async (status) => {
    const casino = await newCasino();
    await reserve(casino.tables[0].seats[0].id, status);

    await expect(service.deleteCasino(casino.id)).rejects.toBeInstanceOf(
      ConflictException,
    );

    expect(await deletedAt(casino.id)).toBeNull();
    const alive = await prisma.pokerTable.count({
      where: { casinoId: casino.id, deletedAt: null },
    });
    expect(alive).toBe(1);
  });

  it('409 si une place est occupée sans réservation (walk-in)', async () => {
    const casino = await newCasino();
    await prisma.seat.update({
      where: { id: casino.tables[0].seats[0].id },
      data: { status: SeatStatus.OCCUPIED },
    });

    await expect(service.deleteCasino(casino.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(await deletedAt(casino.id)).toBeNull();
  });

  it('les réservations terminées ne bloquent pas et restent en base', async () => {
    const casino = await newCasino();
    const seatId = casino.tables[0].seats[0].id;
    await reserve(seatId, ReservationStatus.CANCELLED);
    await reserve(seatId, ReservationStatus.COMPLETED);

    await service.deleteCasino(casino.id);

    expect(await deletedAt(casino.id)).not.toBeNull();
    expect(await prisma.reservation.count({ where: { seatId } })).toBe(2);
  });

  it('émet un TABLE_CHANGED par table active, après le commit', async () => {
    const casino = await newCasino(3);
    const [gone, ...active] = casino.tables;
    await prisma.pokerTable.update({
      where: { id: gone.id },
      data: { deletedAt: new Date() },
    });
    const emit = spyEmit();

    await service.deleteCasino(casino.id);

    expect(emit).toHaveBeenCalledTimes(active.length);
    for (const table of active)
      expect(emit).toHaveBeenCalledWith(DOMAIN_EVENTS.TABLE_CHANGED, {
        casinoId: casino.id,
        tableId: table.id,
      });
  });

  it("une suppression refusée n'émet rien", async () => {
    const casino = await newCasino();
    await reserve(casino.tables[0].seats[0].id, ReservationStatus.CONFIRMED);
    const emit = spyEmit();

    await expect(service.deleteCasino(casino.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(emit).not.toHaveBeenCalled();
  });

  describe('en même temps qu’une réservation', () => {
    // Une heure d'arrivée valide dans deux jours (hors fermeture 5h-8h)
    const validArrival = () => {
      const date = new Date(Date.now() + 2 * DAY_MS);
      while (isCasinoClosed(date)) date.setHours(date.getHours() + 1);
      return date;
    };

    it('réservation commitée en premier : la suppression attend puis renvoie 409', async () => {
      const casino = await newCasino();
      const seatId = casino.tables[0].seats[0].id;
      let pending!: Promise<unknown>;
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Seat" WHERE id = ${seatId} FOR UPDATE`;
        await tx.reservation.create({
          data: {
            userId,
            seatId,
            status: ReservationStatus.PENDING_PAYMENT,
            arrivalAt: validArrival(),
          },
        });
        pending = service.deleteCasino(casino.id);
        pending.catch(() => undefined);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

      await expect(pending).rejects.toBeInstanceOf(ConflictException);
      expect(await deletedAt(casino.id)).toBeNull();
    });

    it('lancées ensemble : jamais une réservation active dans un casino supprimé', async () => {
      for (let i = 0; i < 10; i++) {
        const casino = await newCasino();
        const seatId = casino.tables[0].seats[0].id;

        const results = await Promise.allSettled([
          service.deleteCasino(casino.id),
          reservations.create(userId, { seatId, arrivalAt: validArrival() }),
        ]);

        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        await prisma.reservation.deleteMany({ where: { userId } });
      }
    });
  });
});
