import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '../../generated/prisma/client';
import { PokerVariant, TableStatus } from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateTableDto } from '../dto/create-table.dto';
import { TablesService } from '../tables.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';

// Test unitaire : PrismaService est remplacé par un mock, aucune base n'est touchée.
describe('TablesService', () => {
  let service: TablesService;
  const prismaMock = {
    pokerTable: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    seat: {
      count: jest.fn(),
      updateMany: jest.fn(),
      createMany: jest.fn(),
    },
    reservation: {
      findMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
    // Transaction interactive : le callback reçoit le mock lui-même comme `tx`.
    $transaction: jest.fn(
      (callback: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
        callback(prismaMock),
    ),
  };

  // Les événements partent APRÈS le commit : on vérifie qu'ils sont émis quand
  // l'écriture réussit, et jamais quand elle échoue.
  const eventsMock = { emit: jest.fn() };

  const casinoId = 'f79900e4-ed42-4236-8e93-3bf2ab820f01';

  // Fabrique un DTO de table valide, modifiable via overrides.
  const makeDto = (
    overrides: Partial<CreateTableDto> = {},
  ): CreateTableDto => ({
    name: 'Table test',
    variant: PokerVariant.TEXAS_HOLDEM,
    smallBlind: 1,
    bigBlind: 2,
    maxSeats: 6,
    ...overrides,
  });

  // Fabrique une erreur Prisma avec le code donné.
  const makePrismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('prisma error', {
      code,
      clientVersion: 'test',
    });

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        TablesService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: EventEmitter2, useValue: eventsMock },
      ],
    }).compile();
    service = moduleRef.get(TablesService);
  });

  describe('create', () => {
    it('renvoie la table créée par Prisma avec maxSeats sièges numérotés à partir de 1', async () => {
      const fakeTable = { id: 'table-1', seats: [] };
      prismaMock.pokerTable.create.mockResolvedValue(fakeTable);

      const created = await service.create(casinoId, makeDto({ maxSeats: 3 }));

      expect(created).toEqual(fakeTable);
      expect(prismaMock.pokerTable.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            casinoId,
            name: 'Table test',
            seats: {
              createMany: {
                data: [{ seatNumber: 1 }, { seatNumber: 2 }, { seatNumber: 3 }],
              },
            },
          }),
        }),
      );
    });

    it('rejette bigBlind < smallBlind sans appeler Prisma', async () => {
      await expect(
        service.create(casinoId, makeDto({ smallBlind: 10, bigBlind: 5 })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.pokerTable.create).not.toHaveBeenCalled();
    });

    it('accepte bigBlind === smallBlind', async () => {
      prismaMock.pokerTable.create.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await expect(
        service.create(casinoId, makeDto({ smallBlind: 5, bigBlind: 5 })),
      ).resolves.toBeDefined();
    });

    it('rejette OMAHA avec plus de 8 sièges sans appeler Prisma', async () => {
      await expect(
        service.create(
          casinoId,
          makeDto({ variant: PokerVariant.OMAHA, maxSeats: 9 }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.pokerTable.create).not.toHaveBeenCalled();
    });

    it('accepte OMAHA avec 8 sièges', async () => {
      prismaMock.pokerTable.create.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await expect(
        service.create(
          casinoId,
          makeDto({ variant: PokerVariant.OMAHA, maxSeats: 8 }),
        ),
      ).resolves.toBeDefined();
    });

    it('accepte TEXAS_HOLDEM avec 10 sièges', async () => {
      prismaMock.pokerTable.create.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await expect(
        service.create(casinoId, makeDto({ maxSeats: 10 })),
      ).resolves.toBeDefined();
    });

    it('convertit une erreur Prisma P2003 (casinoId inconnu) en BadRequestException', async () => {
      prismaMock.pokerTable.create.mockRejectedValue(makePrismaError('P2003'));

      await expect(service.create(casinoId, makeDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('laisse passer telles quelles les autres erreurs Prisma', async () => {
      const error = makePrismaError('P2002');
      prismaMock.pokerTable.create.mockRejectedValue(error);

      await expect(service.create(casinoId, makeDto())).rejects.toBe(error);
    });

    it('émet TABLE_CHANGED avec l’id de la table créée (lobby et staff en direct)', async () => {
      prismaMock.pokerTable.create.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await service.create(casinoId, makeDto());

      expect(eventsMock.emit).toHaveBeenCalledTimes(1);
      expect(eventsMock.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.TABLE_CHANGED,
        { casinoId, tableId: 'table-1' },
      );
    });

    it('n’émet rien si la création échoue', async () => {
      prismaMock.pokerTable.create.mockRejectedValue(makePrismaError('P2003'));

      await expect(service.create(casinoId, makeDto())).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(eventsMock.emit).not.toHaveBeenCalled();
    });

    it('n’émet rien si les blinds sont refusées', async () => {
      await expect(
        service.create(casinoId, makeDto({ smallBlind: 10, bigBlind: 5 })),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(eventsMock.emit).not.toHaveBeenCalled();
    });
  });

  describe('findById', () => {
    it('renvoie la table en filtrant les tables supprimées', async () => {
      const fakeTable = { id: 'table-1', seats: [] };
      prismaMock.pokerTable.findUnique.mockResolvedValue(fakeTable);

      await expect(service.findById(casinoId, 'table-1')).resolves.toEqual(
        fakeTable,
      );
      expect(prismaMock.pokerTable.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'table-1',
            deletedAt: null,
            casinoId,
            casino: { deletedAt: null },
          },
        }),
      );
    });

    it('lève NotFoundException si Prisma ne trouve rien', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(null);

      await expect(
        service.findById(casinoId, 'inconnue'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('ajoute reserved à chaque place selon les réservations du jour', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue({
        id: 'table-1',
        seats: [{ id: 's1' }, { id: 's2' }],
      });
      prismaMock.reservation.findMany.mockResolvedValue([{ seatId: 's2' }]);

      await expect(service.findById(casinoId, 'table-1')).resolves.toEqual({
        id: 'table-1',
        seats: [
          { id: 's1', reserved: false },
          { id: 's2', reserved: true },
        ],
      });
      expect(prismaMock.reservation.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('findAll', () => {
    it('renvoie les tables non supprimées triées par nom', async () => {
      const fakeTables = [
        { id: 'table-1', seats: [] },
        { id: 'table-2', seats: [] },
      ];
      prismaMock.pokerTable.findMany.mockResolvedValue(fakeTables);

      await expect(service.findAll(casinoId)).resolves.toEqual(fakeTables);
      expect(prismaMock.pokerTable.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { deletedAt: null, casinoId, casino: { deletedAt: null } },
          orderBy: { name: 'asc' },
        }),
      );
    });

    it('lit les réservations de toutes les tables en une seule requête', async () => {
      prismaMock.pokerTable.findMany.mockResolvedValue([
        { id: 'table-1', seats: [{ id: 's1' }] },
        { id: 'table-2', seats: [{ id: 's2' }] },
      ]);
      prismaMock.reservation.findMany.mockResolvedValue([{ seatId: 's1' }]);

      await expect(service.findAll(casinoId)).resolves.toEqual([
        { id: 'table-1', seats: [{ id: 's1', reserved: true }] },
        { id: 'table-2', seats: [{ id: 's2', reserved: false }] },
      ]);
      expect(prismaMock.reservation.findMany).toHaveBeenCalledTimes(1);
      expect(prismaMock.reservation.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ seatId: { in: ['s1', 's2'] } }),
        }),
      );
    });
  });

  describe('updateTable', () => {
    // Table telle que renvoyée par findById avant la mise à jour
    const existingTable = {
      id: 'table-1',
      variant: PokerVariant.TEXAS_HOLDEM,
      smallBlind: 5,
      bigBlind: 10,
      maxSeats: 6,
      seats: [],
    };

    beforeEach(() => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(existingTable);
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 1 });
    });

    it('lève ConflictException si un autre PUT a changé maxSeats entre-temps', async () => {
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateTable(casinoId, 'table-1', makeDto({ maxSeats: 8 })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prismaMock.pokerTable.updateMany).toHaveBeenCalledWith({
        where: { id: 'table-1', deletedAt: null, maxSeats: 6 },
        data: { maxSeats: 8 },
      });
      expect(prismaMock.seat.createMany).not.toHaveBeenCalled();
      expect(prismaMock.pokerTable.update).not.toHaveBeenCalled();
    });

    it('lève NotFoundException sans appeler update si la table n’existe pas', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(null);

      await expect(
        service.updateTable(casinoId, 'inconnue', makeDto()),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.pokerTable.update).not.toHaveBeenCalled();
    });

    it('rejette une bigBlind inférieure à la smallBlind du DTO', async () => {
      await expect(
        service.updateTable(
          casinoId,
          'table-1',
          makeDto({ smallBlind: 10, bigBlind: 5 }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.pokerTable.update).not.toHaveBeenCalled();
    });

    it('rejette le passage en OMAHA d’une table de plus de 8 sièges', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue({
        ...existingTable,
        maxSeats: 9,
      });

      await expect(
        service.updateTable(
          casinoId,
          'table-1',
          makeDto({ variant: PokerVariant.OMAHA, maxSeats: 9 }),
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prismaMock.pokerTable.update).not.toHaveBeenCalled();
    });

    it('remplace toute la configuration et renvoie la table mise à jour', async () => {
      const updated = { id: 'table-1', seats: [] };
      prismaMock.pokerTable.update.mockResolvedValue(updated);
      const dto = makeDto({ name: 'Renommée', smallBlind: 2, bigBlind: 4 });

      await expect(
        service.updateTable(casinoId, 'table-1', dto),
      ).resolves.toEqual(updated);
      expect(prismaMock.pokerTable.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'table-1' },
          data: dto,
        }),
      );
    });

    it('émet TABLE_CHANGED après la mise à jour', async () => {
      prismaMock.pokerTable.update.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await service.updateTable(casinoId, 'table-1', makeDto());

      expect(eventsMock.emit).toHaveBeenCalledTimes(1);
      expect(eventsMock.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.TABLE_CHANGED,
        {
          casinoId,
          tableId: 'table-1',
        },
      );
    });

    it('n’émet rien si la transaction échoue', async () => {
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.updateTable(casinoId, 'table-1', makeDto({ maxSeats: 8 })),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(eventsMock.emit).not.toHaveBeenCalled();
    });
  });

  describe('updateState', () => {
    beforeEach(() => {
      prismaMock.pokerTable.findUnique.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });
    });

    it('lève NotFoundException sans appeler update si la table n’existe pas', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(null);

      await expect(
        service.updateState(casinoId, 'inconnue', {
          status: TableStatus.PAUSED,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.pokerTable.update).not.toHaveBeenCalled();
    });

    it('change le statut sans toucher moneyUpdatedAt si moneyOnTable est absent', async () => {
      const updated = { id: 'table-1', seats: [] };
      prismaMock.pokerTable.update.mockResolvedValue(updated);

      await expect(
        service.updateState(casinoId, 'table-1', {
          status: TableStatus.PAUSED,
        }),
      ).resolves.toEqual(updated);
      expect(prismaMock.pokerTable.update).toHaveBeenCalledTimes(1);
      expect(prismaMock.pokerTable.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'table-1' },
          data: { status: TableStatus.PAUSED },
        }),
      );
    });

    it('met à jour moneyUpdatedAt quand moneyOnTable est fourni, même à 0', async () => {
      prismaMock.pokerTable.update.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await service.updateState(casinoId, 'table-1', { moneyOnTable: 0 });

      expect(prismaMock.pokerTable.update).toHaveBeenCalledTimes(1);
      expect(prismaMock.pokerTable.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { moneyOnTable: 0, moneyUpdatedAt: expect.any(Date) },
        }),
      );
    });

    it('renvoie la table avec ses sièges', async () => {
      prismaMock.pokerTable.update.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await service.updateState(casinoId, 'table-1', {
        status: TableStatus.OPEN,
      });

      expect(prismaMock.pokerTable.update).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({ seats: expect.anything() }),
        }),
      );
    });

    it.each([
      ['statut seul', { status: TableStatus.PAUSED }],
      ['argent seul', { moneyOnTable: 500 }],
      ['statut + argent', { status: TableStatus.OPEN, moneyOnTable: 0 }],
    ])('%s : un seul TABLE_CHANGED', async (_label, dto) => {
      prismaMock.pokerTable.update.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });

      await service.updateState(casinoId, 'table-1', dto);

      expect(eventsMock.emit).toHaveBeenCalledTimes(1);
      expect(eventsMock.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.TABLE_CHANGED,
        {
          casinoId,
          tableId: 'table-1',
        },
      );
    });

    it('n’émet rien si la table n’existe pas', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(null);

      await expect(
        service.updateState(casinoId, 'inconnue', { moneyOnTable: 1 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(eventsMock.emit).not.toHaveBeenCalled();
    });
  });

  describe('deleteTable', () => {
    beforeEach(() => {
      prismaMock.pokerTable.findUnique.mockResolvedValue({
        id: 'table-1',
        seats: [],
      });
      prismaMock.reservation.findMany.mockResolvedValue([]);
      prismaMock.seat.count.mockResolvedValue(0);
    });

    it('lève ConflictException sans supprimer si un walk-in occupe une place', async () => {
      prismaMock.seat.count.mockResolvedValue(1);

      await expect(
        service.deleteTable(casinoId, 'table-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prismaMock.seat.count).toHaveBeenCalledWith({
        where: { tableId: 'table-1', deletedAt: null, status: 'OCCUPIED' },
      });
      expect(prismaMock.pokerTable.updateMany).not.toHaveBeenCalled();
    });

    it('lève NotFoundException sans supprimer si la table n’est pas dans ce casino', async () => {
      prismaMock.pokerTable.findUnique.mockResolvedValue(null);

      await expect(
        service.deleteTable(casinoId, 'autre-casino'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prismaMock.reservation.findMany).not.toHaveBeenCalled();
      expect(prismaMock.pokerTable.updateMany).not.toHaveBeenCalled();
    });

    it('lève ConflictException sans supprimer si une réservation active est à venir', async () => {
      prismaMock.reservation.findMany.mockResolvedValue([
        { arrivalAt: new Date(Date.now() + 24 * 60 * 60 * 1000) },
      ]);

      await expect(
        service.deleteTable(casinoId, 'table-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prismaMock.pokerTable.updateMany).not.toHaveBeenCalled();
    });

    it('marque la table comme supprimée si elle ne l’est pas déjà', async () => {
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.deleteTable(casinoId, 'table-1'),
      ).resolves.toBeUndefined();
      expect(prismaMock.pokerTable.updateMany).toHaveBeenCalledWith({
        where: { id: 'table-1', deletedAt: null, casinoId },
        data: { deletedAt: expect.any(Date) },
      });
    });

    it('lève NotFoundException si aucune table n’a été modifiée', async () => {
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.deleteTable(casinoId, 'inconnue'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('émet TABLE_CHANGED après la suppression', async () => {
      prismaMock.pokerTable.updateMany.mockResolvedValue({ count: 1 });

      await service.deleteTable(casinoId, 'table-1');

      expect(eventsMock.emit).toHaveBeenCalledTimes(1);
      expect(eventsMock.emit).toHaveBeenCalledWith(
        DOMAIN_EVENTS.TABLE_CHANGED,
        {
          casinoId,
          tableId: 'table-1',
        },
      );
    });

    it('n’émet rien si la suppression est refusée', async () => {
      prismaMock.seat.count.mockResolvedValue(1);

      await expect(
        service.deleteTable(casinoId, 'table-1'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(eventsMock.emit).not.toHaveBeenCalled();
    });
  });
});
