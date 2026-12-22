import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AppModule } from '../../app.module';
import {
  CasinoRole,
  OAuthProvider,
  PokerVariant,
  ReservationStatus,
} from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentsService } from '../../payments/payments.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';
import { UsersService } from '../users.service';
import { WebsocketsGateway } from '../../websockets/websockets.gateway';
import { MailService } from '../../mail/mail.service';

/*
 * Test d'intégration (vraie base de dev, DATABASE_URL) écrit à partir du ticket
 * RGPD, pas du code. UsersService.deleteAccount(userId, language) doit :
 *  - 404 si l'utilisateur n'existe pas ou est déjà supprimé ;
 *  - 409 s'il est le SEUL OWNER d'un casino non fermé, sans rien modifier ;
 *  - 409 s'il est assis à une table (réservation SEATED), sans rien modifier ;
 *  - dans UNE transaction : anonymiser firstName/lastName/email/birthDate/phone
 *    et le pseudo (deleted-<id>), passwordHash = null, deletedAt = maintenant,
 *    ligne gardée ; annuler TOUTES ses réservations CONFIRMED (même si l'heure
 *    d'arrivée est passée), expirer ses PENDING_PAYMENT, supprimer ses
 *    memberships et ses comptes OAuth (lien 42) ;
 *  - après le commit : émettre user.deleted et faire rembourser / annuler les
 *    paiements (Stripe : jamais appelé ici, PaymentsService est espionné).
 * Rien ne doit toucher les données des AUTRES utilisateurs.
 */
describe('UsersService.deleteAccount (intégration)', () => {
  let moduleRef: TestingModule;
  let service: UsersService;
  let prisma: PrismaService;
  let payments: PaymentsService;
  let emitter: EventEmitter2;

  let refundSpy: jest.SpiedFunction<PaymentsService['refundIfOrphan']>;
  let cancelIntentsSpy: jest.SpiedFunction<PaymentsService['cancelIntents']>;
  let emitted: { name: string; payload: any }[];

  // pseudo <= 20 caractères : préfixe de 10 + "-" + nom court
  const prefix = `d-${Date.now().toString(36)}`;
  const casinoIds: string[] = [];
  const seatIds: string[] = [];
  let nextSeat = 0;

  const DAY = 24 * 60 * 60 * 1000;
  // Jour J+n à 18h UTC : une réservation active max par joueur et par jour.
  const dayAt = (n: number) => {
    const d = new Date(Date.now() + n * DAY);
    d.setUTCHours(18, 0, 0, 0);
    return d;
  };

  // Ids de tous les users créés : le pseudo est anonymisé à la suppression,
  // le nettoyage ne peut donc pas les retrouver par leur préfixe.
  const userIds: string[] = [];
  const createUser = async (name: string) => {
    const user = await prisma.user.create({
      data: {
        email: `${prefix}-${name}@gmail.com`,
        pseudo: `${prefix}-${name}`,
        firstName: 'Alice',
        lastName: `Martin${name}`,
        birthDate: new Date('1990-05-17'),
        phone: '+41791234567',
        passwordHash: '$argon2id$v=19$real-hash',
      },
    });
    userIds.push(user.id);
    return user;
  };

  const createCasino = async (name: string, deletedAt: Date | null = null) => {
    const casino = await prisma.casino.create({
      data: {
        name: `${prefix}-${name}`,
        city: 'Test',
        address: `${prefix}-${name}-addr`,
        deletedAt,
      },
    });
    casinoIds.push(casino.id);
    return casino;
  };

  const addMember = (userId: string, casinoId: string, role: CasinoRole) =>
    prisma.membership.create({ data: { userId, casinoId, role } });

  // Chaque réservation sur sa propre place : pas de conflit d'index partiel.
  const reserve = (
    userId: string,
    status: ReservationStatus,
    arrivalAt: Date,
  ) =>
    prisma.reservation.create({
      data: { userId, seatId: seatIds[nextSeat++], status, arrivalAt },
    });

  const userDeletedEvents = () =>
    emitted.filter((e) => e.name === DOMAIN_EVENTS.USER_DELETED);

  const waitFor = async (check: () => boolean, ms = 2000) => {
    const end = Date.now() + ms;
    while (!check() && Date.now() < end)
      await new Promise((r) => setTimeout(r, 20));
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();

    service = moduleRef.get(UsersService, { strict: false });
    prisma = moduleRef.get(PrismaService, { strict: false });
    payments = moduleRef.get(PaymentsService, { strict: false });
    emitter = moduleRef.get(EventEmitter2, { strict: false });

    // Pas de app.listen() ici : Socket.IO ne démarre pas et gateway.server reste
    // undefined. Un faux serveur vide évite que le listener websockets logue une
    // erreur à chaque suppression (ses propres tests sont à part).
    const gateway = moduleRef.get(WebsocketsGateway, { strict: false });
    // to().to().emit() : depuis TSK-99, une suppression renvoie aussi le
    // table:state des tables dont des réservations ont été annulées.
    const noSockets: Record<string, unknown> = {
      fetchSockets: async () => [],
      disconnectSockets: () => undefined,
      to: () => noSockets,
      emit: () => true,
    };
    (gateway as unknown as { server: unknown }).server = {
      in: () => noSockets,
      to: () => noSockets,
    };

    // Un casino « réservations » avec assez de places pour tout le fichier
    // (10 places max par table : 4 tables).
    const casino = await createCasino('resa');
    for (let t = 0; t < 4; t++) {
      const table = await prisma.pokerTable.create({
        data: {
          casinoId: casino.id,
          name: `${prefix}-table-${t}`,
          variant: PokerVariant.TEXAS_HOLDEM,
          smallBlind: 1,
          bigBlind: 2,
          maxSeats: 10,
          seats: {
            createMany: {
              data: Array.from({ length: 10 }, (_, i) => ({
                seatNumber: i + 1,
              })),
            },
          },
        },
        include: { seats: true },
      });
      seatIds.push(...table.seats.map((s) => s.id));
    }
  });

  beforeEach(() => {
    emitted = [];
    const record = (
      name: string | symbol | (string | symbol)[],
      payload: unknown,
    ) => {
      emitted.push({ name: String(name), payload });
    };
    const realEmit = emitter.emit.bind(emitter);
    const realEmitAsync = emitter.emitAsync.bind(emitter);
    jest.spyOn(emitter, 'emit').mockImplementation((name, ...args) => {
      record(name, args[0]);
      return realEmit(name, ...args);
    });
    jest.spyOn(emitter, 'emitAsync').mockImplementation((name, ...args) => {
      record(name, args[0]);
      return realEmitAsync(name, ...args);
    });
    // Jamais de vrai email ni de vrai appel Stripe depuis ce test.
    jest
      .spyOn(moduleRef.get(MailService, { strict: false }), 'send')
      .mockResolvedValue({} as never);
    refundSpy = jest
      .spyOn(payments, 'refundIfOrphan')
      .mockResolvedValue(undefined as never);
    cancelIntentsSpy = jest
      .spyOn(payments, 'cancelIntents')
      .mockResolvedValue(0 as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    const users = { id: { in: userIds } };
    await prisma.payment.deleteMany({
      where: { reservation: { user: users } },
    });
    await prisma.reservation.deleteMany({ where: { user: users } });
    await prisma.membership.deleteMany({
      where: { casinoId: { in: casinoIds } },
    });
    await prisma.seat.deleteMany({
      where: { table: { casinoId: { in: casinoIds } } },
    });
    await prisma.pokerTable.deleteMany({
      where: { casinoId: { in: casinoIds } },
    });
    await prisma.casino.deleteMany({ where: { id: { in: casinoIds } } });
    await prisma.oAuthAccount.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: users });
    await moduleRef.close();
  });

  // ------------------------------------------------------------------ profil
  describe('anonymisation du profil', () => {
    it('remplace les champs personnels et le pseudo, garde la ligne', async () => {
      const user = await createUser('anon');
      await service.deleteAccount(user.id, 'en');

      const after = await prisma.user.findUnique({ where: { id: user.id } });
      expect(after).not.toBeNull();
      // pour un compte 42, le pseudo est le login 42 : il identifie la personne
      expect(after!.pseudo).toBe(`deleted-${user.id}`);
      expect(after!.firstName).not.toBe(user.firstName);
      expect(after!.lastName).not.toBe(user.lastName);
      expect(after!.email).not.toBe(user.email);
      expect(after!.email).not.toContain('gmail');
      expect(after!.birthDate.getTime()).not.toBe(user.birthDate.getTime());
      expect(after!.phone).not.toBe(user.phone);
    });

    it('met passwordHash à null et deletedAt à maintenant', async () => {
      const user = await createUser('pwd');
      const before = Date.now();
      await service.deleteAccount(user.id, 'en');
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });

      expect(after.passwordHash).toBeNull();
      expect(after.deletedAt).not.toBeNull();
      expect(after.deletedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(after.deletedAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    });

    it("ne laisse aucune valeur personnelle d'origine dans la ligne", async () => {
      const user = await createUser('leak');
      await service.deleteAccount(user.id, 'en');
      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      const dump = JSON.stringify({
        ...after,
        id: undefined,
      }).toLowerCase();

      expect(dump).not.toContain(user.pseudo);
      expect(dump).not.toContain('alice');
      expect(dump).not.toContain('martinleak');
      expect(dump).not.toContain('gmail');
      expect(dump).not.toContain('1990-05-17');
      expect(dump).not.toContain('791234567');
      expect(dump).not.toContain('real-hash');
    });

    it('supprime les comptes OAuth (lien 42) du user, pas ceux des autres', async () => {
      const user = await createUser('oauth');
      const other = await createUser('oautho');
      await prisma.oAuthAccount.create({
        data: {
          userId: user.id,
          provider: OAuthProvider.FORTY_TWO,
          providerAccountId: `${prefix}-42-me`,
        },
      });
      await prisma.oAuthAccount.create({
        data: {
          userId: other.id,
          provider: OAuthProvider.FORTY_TWO,
          providerAccountId: `${prefix}-42-other`,
        },
      });

      await service.deleteAccount(user.id, 'en');

      expect(
        await prisma.oAuthAccount.count({ where: { userId: user.id } }),
      ).toBe(0);
      expect(
        await prisma.oAuthAccount.count({ where: { userId: other.id } }),
      ).toBe(1);
    });

    it("le pseudo d'origine redevient libre", async () => {
      const user = await createUser('free');
      await service.deleteAccount(user.id, 'en');

      await expect(
        prisma.user
          .create({
            data: {
              email: `${prefix}-free2@gmail.com`,
              pseudo: user.pseudo,
              firstName: 'Bob',
              lastName: 'Free',
              birthDate: new Date('1990-01-01'),
            },
          })
          .then((u) => userIds.push(u.id)),
      ).resolves.not.toThrow();
    });

    it("deux comptes supprimés n'entrent pas en conflit (email unique)", async () => {
      const a = await createUser('twoa');
      const b = await createUser('twob');
      await service.deleteAccount(a.id, 'en');
      await expect(service.deleteAccount(b.id, 'en')).resolves.not.toThrow();
    });

    it("ne touche pas au profil d'un autre utilisateur", async () => {
      const target = await createUser('tgt');
      const other = await createUser('oth');
      await service.deleteAccount(target.id, 'en');

      const untouched = await prisma.user.findUniqueOrThrow({
        where: { id: other.id },
      });
      expect(untouched).toEqual(other);
    });
  });

  // ------------------------------------------------------------- 404 / 409
  describe('refus', () => {
    it("404 pour un utilisateur qui n'existe pas", async () => {
      await expect(
        service.deleteAccount('00000000-0000-4000-8000-000000000000', 'en'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(userDeletedEvents()).toHaveLength(0);
    });

    it('404 au deuxième appel : supprimer deux fois est refusé', async () => {
      const user = await createUser('twice');
      await service.deleteAccount(user.id, 'en');
      const firstPass = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      emitted = [];

      await expect(service.deleteAccount(user.id, 'en')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      // rien n'a bougé, aucun nouvel événement
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).toEqual(firstPass);
      expect(userDeletedEvents()).toHaveLength(0);
    });

    it("409 si seul OWNER d'un casino ouvert, et rien n'est modifié", async () => {
      const user = await createUser('sole');
      const casino = await createCasino('sole');
      await addMember(user.id, casino.id, CasinoRole.OWNER);
      const resa = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(3),
      );

      await expect(service.deleteAccount(user.id, 'en')).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).toEqual(user);
      expect(
        await prisma.membership.count({ where: { userId: user.id } }),
      ).toBe(1);
      expect(
        (await prisma.reservation.findUniqueOrThrow({ where: { id: resa.id } }))
          .status,
      ).toBe(ReservationStatus.CONFIRMED);
      expect(userDeletedEvents()).toHaveLength(0);
      expect(refundSpy).not.toHaveBeenCalled();
      expect(cancelIntentsSpy).not.toHaveBeenCalled();
    });

    it("409 s'il est assis à une table (SEATED), et rien n'est modifié", async () => {
      const user = await createUser('seat');
      const seated = await reserve(user.id, ReservationStatus.SEATED, dayAt(0));
      const later = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(12),
      );

      await expect(service.deleteAccount(user.id, 'en')).rejects.toBeInstanceOf(
        ConflictException,
      );

      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: user.id } }),
      ).toEqual(user);
      const rows = await prisma.reservation.findMany({
        where: { id: { in: [seated.id, later.id] } },
      });
      expect(rows.map((r) => r.status).sort()).toEqual(
        [ReservationStatus.CONFIRMED, ReservationStatus.SEATED].sort(),
      );
      expect(userDeletedEvents()).toHaveLength(0);
      expect(refundSpy).not.toHaveBeenCalled();
    });

    it('409 aussi quand les autres membres du casino ne sont que FLOOR', async () => {
      const user = await createUser('solef');
      const floor = await createUser('floor');
      const casino = await createCasino('solef');
      await addMember(user.id, casino.id, CasinoRole.OWNER);
      await addMember(floor.id, casino.id, CasinoRole.FLOOR);

      await expect(service.deleteAccount(user.id, 'en')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it("409 si seul OWNER de l'un de ses casinos, même co-OWNER d'un autre", async () => {
      const user = await createUser('mix');
      const partner = await createUser('mixp');
      const shared = await createCasino('mixs');
      const alone = await createCasino('mixa');
      await addMember(user.id, shared.id, CasinoRole.OWNER);
      await addMember(partner.id, shared.id, CasinoRole.OWNER);
      await addMember(user.id, alone.id, CasinoRole.OWNER);

      await expect(service.deleteAccount(user.id, 'en')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  // ----------------------------------------------------- casinos autorisés
  describe('casinos qui ne bloquent pas', () => {
    it("co-OWNER : supprimé, l'autre OWNER reste", async () => {
      const user = await createUser('coown');
      const partner = await createUser('cop');
      const casino = await createCasino('coown');
      await addMember(user.id, casino.id, CasinoRole.OWNER);
      await addMember(partner.id, casino.id, CasinoRole.OWNER);

      await service.deleteAccount(user.id, 'en');

      const owners = await prisma.membership.findMany({
        where: { casinoId: casino.id, role: CasinoRole.OWNER },
      });
      expect(owners.map((m) => m.userId)).toEqual([partner.id]);
    });

    it("seul OWNER d'un casino fermé (deletedAt) : supprimé", async () => {
      const user = await createUser('closed');
      const casino = await createCasino('closed', new Date());
      await addMember(user.id, casino.id, CasinoRole.OWNER);

      await expect(service.deleteAccount(user.id, 'en')).resolves.not.toThrow();
    });

    it('simple FLOOR : supprimé et son membership disparaît', async () => {
      const user = await createUser('flr');
      const owner = await createUser('flro');
      const casino = await createCasino('flr');
      await addMember(owner.id, casino.id, CasinoRole.OWNER);
      await addMember(user.id, casino.id, CasinoRole.FLOOR);

      await service.deleteAccount(user.id, 'en');

      expect(
        await prisma.membership.count({ where: { userId: user.id } }),
      ).toBe(0);
      expect(
        await prisma.membership.count({ where: { userId: owner.id } }),
      ).toBe(1);
    });
  });

  // ------------------------------------------------------------ réservations
  describe('réservations', () => {
    it('CONFIRMED à venir -> CANCELLED avec cancelledAt', async () => {
      const user = await createUser('cnf');
      const resa = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(2),
      );

      await service.deleteAccount(user.id, 'en');

      const after = await prisma.reservation.findUniqueOrThrow({
        where: { id: resa.id },
      });
      expect(after.status).toBe(ReservationStatus.CANCELLED);
      expect(after.cancelledAt).not.toBeNull();
    });

    it('PENDING_PAYMENT -> EXPIRED, même créée il y a une seconde', async () => {
      const user = await createUser('pnd');
      const resa = await reserve(
        user.id,
        ReservationStatus.PENDING_PAYMENT,
        dayAt(4),
      );

      await service.deleteAccount(user.id, 'en');

      expect(
        (await prisma.reservation.findUniqueOrThrow({ where: { id: resa.id } }))
          .status,
      ).toBe(ReservationStatus.EXPIRED);
    });

    it("CONFIRMED dont l'heure d'arrivée est passée (pas de check-in) -> CANCELLED aussi", async () => {
      const user = await createUser('late');
      const late = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(-3),
      );

      await service.deleteAccount(user.id, 'en');

      const after = await prisma.reservation.findUniqueOrThrow({
        where: { id: late.id },
      });
      expect(after.status).toBe(ReservationStatus.CANCELLED);
      expect(after.cancelledAt).not.toBeNull();
    });

    it("l'historique terminé n'est pas réécrit", async () => {
      const user = await createUser('past');
      const done = await reserve(
        user.id,
        ReservationStatus.CANCELLED,
        dayAt(5),
      );
      const completed = await reserve(
        user.id,
        ReservationStatus.COMPLETED,
        dayAt(-4),
      );

      await service.deleteAccount(user.id, 'en');

      const rows = await prisma.reservation.findMany({
        where: { id: { in: [done.id, completed.id] } },
      });
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[done.id]).toEqual(done);
      expect(byId[completed.id]).toEqual(completed);
    });

    it("ne touche pas aux réservations d'un autre utilisateur", async () => {
      const user = await createUser('mine');
      const other = await createUser('their');
      await reserve(user.id, ReservationStatus.CONFIRMED, dayAt(6));
      const theirConfirmed = await reserve(
        other.id,
        ReservationStatus.CONFIRMED,
        dayAt(6),
      );
      const theirPending = await reserve(
        other.id,
        ReservationStatus.PENDING_PAYMENT,
        dayAt(7),
      );
      // une PENDING « vieille » : un cron l'expirerait, pas la suppression d'un autre
      await prisma.reservation.update({
        where: { id: theirPending.id },
        data: { createdAt: new Date(Date.now() - DAY) },
      });

      await service.deleteAccount(user.id, 'en');

      const rows = await prisma.reservation.findMany({
        where: { userId: other.id },
      });
      expect(rows.map((r) => r.status).sort()).toEqual(
        [ReservationStatus.CONFIRMED, ReservationStatus.PENDING_PAYMENT].sort(),
      );
      expect(
        rows.find((r) => r.id === theirConfirmed.id)!.cancelledAt,
      ).toBeNull();
    });
  });

  // ------------------------------------------------ après commit : événement
  describe('après le commit', () => {
    it('émet user.deleted une seule fois avec les bons ids', async () => {
      const user = await createUser('evt');
      const confirmed = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(8),
      );
      const pending = await reserve(
        user.id,
        ReservationStatus.PENDING_PAYMENT,
        dayAt(9),
      );
      const late = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(-2),
      );
      await reserve(user.id, ReservationStatus.COMPLETED, dayAt(-5));

      const before = Date.now();
      await service.deleteAccount(user.id, 'en');

      const events = userDeletedEvents();
      expect(events).toHaveLength(1);
      expect(events[0].payload.userId).toBe(user.id);
      expect([...events[0].payload.cancelledIds].sort()).toEqual(
        [confirmed.id, late.id].sort(),
      );
      expect(events[0].payload.expiredIds).toEqual([pending.id]);
      // l'adresse d'AVANT l'anonymisation, pour l'email de confirmation
      expect(events[0].payload.email).toBe(user.email);
      expect(events[0].payload.at).toBeInstanceOf(Date);
      expect(events[0].payload.at.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("l'événement part avec des listes vides si rien à annuler", async () => {
      const user = await createUser('empty');
      await service.deleteAccount(user.id, 'en');

      const [event] = userDeletedEvents();
      expect(event.payload.cancelledIds).toEqual([]);
      expect(event.payload.expiredIds).toEqual([]);
    });

    it('rembourse chaque réservation annulée et annule les intents en attente', async () => {
      const user = await createUser('pay');
      const confirmed = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(10),
      );
      const pending = await reserve(
        user.id,
        ReservationStatus.PENDING_PAYMENT,
        dayAt(11),
      );

      await service.deleteAccount(user.id, 'en');
      await waitFor(
        () =>
          refundSpy.mock.calls.length > 0 &&
          cancelIntentsSpy.mock.calls.length > 0,
      );

      expect(refundSpy).toHaveBeenCalledWith(
        expect.objectContaining({ reservationId: confirmed.id }),
      );
      const cancelled = cancelIntentsSpy.mock.calls.flatMap(([ids]) => ids);
      expect(cancelled).toContain(pending.id);
    });

    it('la base est déjà commitée quand Stripe est appelé', async () => {
      const user = await createUser('order');
      const confirmed = await reserve(
        user.id,
        ReservationStatus.CONFIRMED,
        dayAt(12),
      );
      let seenStatus: string | undefined;
      refundSpy.mockImplementation(async () => {
        const row = await prisma.reservation.findUniqueOrThrow({
          where: { id: confirmed.id },
        });
        seenStatus = row.status;
        return undefined as never;
      });

      await service.deleteAccount(user.id, 'en');
      await waitFor(() => seenStatus !== undefined);

      expect(seenStatus).toBe(ReservationStatus.CANCELLED);
    });

    it('un échec Stripe ne fait pas échouer la suppression', async () => {
      const user = await createUser('fail');
      await reserve(user.id, ReservationStatus.CONFIRMED, dayAt(13));
      await reserve(user.id, ReservationStatus.PENDING_PAYMENT, dayAt(14));
      refundSpy.mockRejectedValue(new Error('stripe down'));
      cancelIntentsSpy.mockRejectedValue(new Error('stripe down'));
      // échec voulu : le listener le logue, on ne pollue pas la sortie du test
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => {});

      await expect(service.deleteAccount(user.id, 'en')).resolves.not.toThrow();
      await waitFor(() => logged.mock.calls.length >= 2);

      const after = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(after.deletedAt).not.toBeNull();
      expect(logged).toHaveBeenCalled();
    });
  });

  // ------------------------------------------------------------ concurrence
  it('deux co-OWNER qui se suppriment en même temps : un seul passe', async () => {
    const a = await createUser('racea');
    const b = await createUser('raceb');
    const casino = await createCasino('race');
    await addMember(a.id, casino.id, CasinoRole.OWNER);
    await addMember(b.id, casino.id, CasinoRole.OWNER);

    const results = await Promise.allSettled([
      service.deleteAccount(a.id, 'en'),
      service.deleteAccount(b.id, 'en'),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    const ko = results.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(ok).toHaveLength(1);
    expect(ko).toHaveLength(1);
    expect(ko[0].reason).toBeInstanceOf(ConflictException);
    expect(
      await prisma.membership.count({
        where: { casinoId: casino.id, role: CasinoRole.OWNER },
      }),
    ).toBe(1);
  });
});
