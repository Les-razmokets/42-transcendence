import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
} from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  CasinoRole,
  PokerVariant,
  ReservationStatus,
  Role,
} from '../src/generated/prisma/client';

/*
 * Admin users routes end to end, behind the REAL global guards (ADMIN only):
 *   GET    /api/admin/users       paginated list, search on pseudo and email
 *   GET    /api/admin/users/:id   one active user
 *   PATCH  /api/admin/users/:id   firstName, lastName, phone, role
 *   DELETE /api/admin/users/:id   GDPR erasure (204), same rules as DELETE /users/me
 *
 * Cleanup is by id: the database is never emptied, so the dev seed survives. The list
 * tests always search on our prefix, so rows from elsewhere cannot change the results.
 */

// Every key an admin may see. An exact comparison catches any leak (passwordHash first).
const ADMIN_USER_KEYS = [
  'birthDate',
  'createdAt',
  'deletedAt',
  'email',
  'firstName',
  'id',
  'lastName',
  'phone',
  'pseudo',
  'role',
  'updatedAt',
];

type Person = 'admin' | 'plain' | 'target';
type Method = 'get' | 'patch' | 'delete';
type Caller = Record<Method, (path: string) => request.Test>;

describe('Admin users routes (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const BASE = '/api/admin/users';
  const PASSWORD = 'Correct-Horse-9-Battery!';
  const PHONE = '+41791234567';
  // pseudo is limited to 20 characters
  const prefix = `a${Date.now().toString(36)}`;
  const PEOPLE: Person[] = ['admin', 'plain', 'target'];

  const ids = {} as Record<Person, string>;
  const agents = {} as Record<Person, ReturnType<typeof request.agent>>;
  let goneId: string; // soft-deleted user

  // Everything created here, for the cleanup (a deleted user loses its pseudo and email).
  const userIds: string[] = [];
  const casinoIds: string[] = [];
  let counter = 0;

  // Serveur HTTP de l'application de test.
  const server = () => app.getHttpServer();
  // Pseudo unique à ce fichier de test.
  const pseudoOf = (name: string) => `${prefix}-${name}`;
  // Email unique à ce fichier de test.
  const emailOf = (name: string) => `${prefix}-${name}@example.com`;

  // ---------------------------------------------------------------- helpers
  // Inscrit un utilisateur par la vraie route d'inscription.
  const register = async (name: string) => {
    const res = await request(server())
      .post('/api/auth/register')
      .send({
        firstName: 'Alice',
        lastName: 'Martin',
        birthDate: '1990-05-17',
        phone: PHONE,
        password: PASSWORD,
        pseudo: pseudoOf(name),
        email: emailOf(name),
      })
      .expect(201);
    userIds.push(res.body.id);
    return res.body.id as string;
  };

  // Connecte un utilisateur et renvoie un agent qui garde son cookie.
  const login = async (name: string) => {
    const agent = request.agent(server());
    await agent
      .post('/api/auth/login')
      .send({ email: emailOf(name), password: PASSWORD })
      .expect(200);
    return agent;
  };

  // Straight to the database: no argon2, for users that never log in.
  const createUser = async (deletedAt: Date | null = null) => {
    const name = `x${++counter}`;
    const user = await prisma.user.create({
      data: {
        pseudo: pseudoOf(name),
        email: emailOf(name),
        firstName: 'Bob',
        lastName: 'Durand',
        birthDate: new Date('1985-03-02'),
        deletedAt,
      },
    });
    userIds.push(user.id);
    return user;
  };

  // Crée un casino directement en base et note son id dans casinoIds.
  const createCasino = async () => {
    const name = `${prefix}-casino-${++counter}`;
    const casino = await prisma.casino.create({
      data: { name, city: 'Lausanne', address: `${name} street` },
    });
    casinoIds.push(casino.id);
    return casino;
  };

  // Relit un utilisateur en base.
  const dbUser = (id: string) =>
    prisma.user.findUniqueOrThrow({ where: { id } });

  // Appelle la liste des utilisateurs en tant qu'admin.
  const list = (query: Record<string, string | number>) =>
    agents.admin.get(BASE).query(query);
  // Modifie un utilisateur en tant qu'admin.
  const patch = (id: string, body: unknown) =>
    agents.admin.patch(`${BASE}/${id}`).send(body as object);
  // Supprime un utilisateur en tant qu'admin.
  const remove = (id: string) => agents.admin.delete(`${BASE}/${id}`);

  // Extrait les ids de la liste renvoyée.
  const idsOf = (res: request.Response) =>
    (res.body.items as { id: string }[]).map((u) => u.id);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    for (const p of PEOPLE) {
      ids[p] = await register(p);
      agents[p] = await login(p);
    }
    goneId = (await createUser(new Date())).id;
  });

  // Every test starts from the same three people.
  beforeEach(async () => {
    for (const p of PEOPLE) {
      await prisma.user.update({
        where: { id: ids[p] },
        data: {
          firstName: 'Alice',
          lastName: 'Martin',
          phone: PHONE,
          role: p === 'admin' ? Role.ADMIN : Role.USER,
        },
      });
    }
  });

  afterAll(async () => {
    if (prisma) {
      const inCasinos = { casinoId: { in: casinoIds } };
      await prisma.reservation.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.seat.deleteMany({ where: { table: inCasinos } });
      await prisma.pokerTable.deleteMany({ where: inCasinos });
      await prisma.membership.deleteMany({ where: inCasinos });
      await prisma.casino.deleteMany({ where: { id: { in: casinoIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await app?.close();
  });

  // ----------------------------------------------------------------- access
  describe('access', () => {
    const ROUTES: [string, Method, boolean, object | undefined][] = [
      ['GET /admin/users', 'get', false, undefined],
      ['GET /admin/users/:id', 'get', true, undefined],
      ['PATCH /admin/users/:id', 'patch', true, { role: 'ADMIN' }],
      ['DELETE /admin/users/:id', 'delete', true, undefined],
    ];

    // Appelle une route admin, avec ou sans id, en tant que `caller`.
    const call = (
      caller: unknown,
      method: Method,
      withId: boolean,
      body?: object,
    ) => {
      const path = withId ? `${BASE}/${ids.target}` : BASE;
      const req = (caller as Caller)[method](path);
      return body ? req.send(body) : req;
    };

    it.each(ROUTES)(
      '%s: 401 without a session, nothing changes',
      async (_label, method, withId, body) => {
        const before = await dbUser(ids.target);
        await call(request(server()), method, withId, body).expect(401);
        expect(await dbUser(ids.target)).toEqual(before);
      },
    );

    it.each(ROUTES)(
      '%s: 403 for a plain user, nothing changes',
      async (_label, method, withId, body) => {
        const before = await dbUser(ids.target);
        await call(agents.plain, method, withId, body).expect(403);
        expect(await dbUser(ids.target)).toEqual(before);
      },
    );

    it('403 for the OWNER of a casino: a casino role gives no site right', async () => {
      const casino = await createCasino();
      await prisma.membership.create({
        data: {
          userId: ids.plain,
          casinoId: casino.id,
          role: CasinoRole.OWNER,
        },
      });

      await agents.plain.get(BASE).expect(403);
    });

    it('403 when a plain user tries to promote themselves', async () => {
      await agents.plain
        .patch(`${BASE}/${ids.plain}`)
        .send({ role: Role.ADMIN })
        .expect(403);
      expect((await dbUser(ids.plain)).role).toBe(Role.USER);
    });
  });

  // ------------------------------------------------------------------- list
  describe('GET /admin/users', () => {
    it('lists active users only, newest first, with the total', async () => {
      // A search of its own, so users created by other tests do not count.
      const search = pseudoOf('list');
      const base = {
        firstName: 'L',
        lastName: 'L',
        birthDate: new Date('1990-01-01'),
      };
      // Crée un utilisateur numéroté, avec une date de création fixe pour
      // tester le tri.
      const make = async (n: number, deletedAt: Date | null = null) => {
        const user = await prisma.user.create({
          data: {
            ...base,
            pseudo: `${search}${n}`,
            email: `${search}${n}@example.com`,
            createdAt: new Date(Date.UTC(2020, 0, n)),
            deletedAt,
          },
        });
        userIds.push(user.id);
        return user.id;
      };
      const first = await make(1);
      const second = await make(2);
      const third = await make(3);
      await make(4, new Date());

      const all = await list({ search }).expect(200);
      expect(idsOf(all)).toEqual([third, second, first]);
      expect(all.body).toMatchObject({ total: 3, page: 1, limit: 20 });

      const page2 = await list({ search, page: 2, limit: 2 }).expect(200);
      expect(idsOf(page2)).toEqual([first]);
      expect(page2.body).toMatchObject({ total: 3, page: 2, limit: 2 });
    });

    it('returns exactly the admin view of each user', async () => {
      const res = await list({ search: pseudoOf('target') }).expect(200);

      expect(Object.keys(res.body).sort()).toEqual([
        'items',
        'limit',
        'page',
        'total',
      ]);
      expect(res.body.items).toHaveLength(1);
      expect(Object.keys(res.body.items[0]).sort()).toEqual(ADMIN_USER_KEYS);
    });

    it.each([
      ['pseudo, ignoring the case', () => pseudoOf('TARGET').toUpperCase()],
      ['email', () => emailOf('target')],
      ['surrounding spaces', () => `  ${pseudoOf('target')}  `],
    ])('search: %s', async (_label, search) => {
      const res = await list({ search: search() }).expect(200);
      expect(idsOf(res)).toEqual([ids.target]);
    });

    it('search without a match: empty page, not an error', async () => {
      const res = await list({ search: `${prefix}-nobody` }).expect(200);
      expect(res.body).toMatchObject({ items: [], total: 0 });
    });

    it.each([
      ['page=0', { page: 0 }],
      ['limit=0', { limit: 0 }],
      ['limit above 100', { limit: 101 }],
      ['page not a number', { page: 'abc' }],
      ['search too long', { search: 'a'.repeat(255) }],
      ['unknown parameter', { role: 'ADMIN' }],
    ])('400 for %s', async (_label, query) => {
      await list(query as Record<string, string | number>).expect(400);
    });
  });

  // --------------------------------------------------------------- read one
  describe('GET /admin/users/:id', () => {
    it('returns the admin view, and nothing more', async () => {
      const res = await agents.admin.get(`${BASE}/${ids.target}`).expect(200);

      expect(Object.keys(res.body).sort()).toEqual(ADMIN_USER_KEYS);
      expect(res.body).toMatchObject({
        id: ids.target,
        pseudo: pseudoOf('target'),
        email: emailOf('target'),
        phone: PHONE,
        role: Role.USER,
        deletedAt: null,
      });
    });

    it('404 for an unknown user', async () => {
      await agents.admin.get(`${BASE}/${randomUUID()}`).expect(404);
    });

    it('404 for a deleted user', async () => {
      await agents.admin.get(`${BASE}/${goneId}`).expect(404);
    });

    it('400 for a malformed id', async () => {
      await agents.admin.get(`${BASE}/not-a-uuid`).expect(400);
    });
  });

  // ----------------------------------------------------------------- update
  describe('PATCH /admin/users/:id', () => {
    it('changes only the field that was sent', async () => {
      const before = await dbUser(ids.target);
      const res = await patch(ids.target, { firstName: 'Zoe' }).expect(200);

      expect(Object.keys(res.body).sort()).toEqual(ADMIN_USER_KEYS);
      expect(res.body.firstName).toBe('Zoe');
      expect(await dbUser(ids.target)).toEqual({
        ...before,
        firstName: 'Zoe',
        updatedAt: expect.any(Date),
      });
    });

    it('phone: null removes the number', async () => {
      const res = await patch(ids.target, { phone: null }).expect(200);
      expect(res.body.phone).toBeNull();
      expect((await dbUser(ids.target)).phone).toBeNull();
    });

    it('applies a role change to an already open session', async () => {
      await agents.target.get(BASE).expect(403);

      await patch(ids.target, { role: Role.ADMIN }).expect(200);
      await agents.target.get(BASE).expect(200);

      await patch(ids.target, { role: Role.USER }).expect(200);
      await agents.target.get(BASE).expect(403);
    });

    it.each([
      ['an empty body', {}],
      ['firstName: null', { firstName: null }],
      ['lastName: null', { lastName: null }],
      ['role: null', { role: null }],
      ['a blank firstName', { firstName: '   ' }],
      ['an unknown role', { role: 'BOSS' }],
      ['an invalid phone', { phone: '123' }],
      ['email', { email: 'new@example.com' }],
      ['pseudo', { pseudo: 'newpseudo' }],
      ['passwordHash', { passwordHash: 'x' }],
      ['a valid field next to a forbidden one', { firstName: 'Zoe', id: 'x' }],
    ])('400 for %s, nothing changes', async (_label, body) => {
      const before = await dbUser(ids.target);
      await patch(ids.target, body).expect(400);
      expect(await dbUser(ids.target)).toEqual(before);
    });

    it('409 when an admin changes their own role, nothing changes', async () => {
      await patch(ids.admin, { role: Role.USER, firstName: 'Zoe' }).expect(409);

      const db = await dbUser(ids.admin);
      expect(db.role).toBe(Role.ADMIN);
      expect(db.firstName).toBe('Alice');
    });

    it('an admin can edit their own name', async () => {
      await patch(ids.admin, { firstName: 'Zoe' }).expect(200);
      expect((await dbUser(ids.admin)).firstName).toBe('Zoe');
    });

    it('404 for an unknown user', async () => {
      await patch(randomUUID(), { firstName: 'Zoe' }).expect(404);
    });

    it('404 for a deleted user, nothing changes', async () => {
      const before = await dbUser(goneId);
      await patch(goneId, { firstName: 'Zoe' }).expect(404);
      expect(await dbUser(goneId)).toEqual(before);
    });

    it('400 for a malformed id', async () => {
      await patch('not-a-uuid', { firstName: 'Zoe' }).expect(400);
    });
  });

  // ----------------------------------------------------------------- delete
  // Each test deletes a user of its own: the three shared people must survive.
  describe('DELETE /admin/users/:id', () => {
    it('204: anonymized, and gone from the admin routes', async () => {
      const user = await createUser();
      const res = await remove(user.id).expect(204);
      expect(res.body).toEqual({});

      const db = await dbUser(user.id);
      expect(db.deletedAt).not.toBeNull();
      expect(db.pseudo).not.toBe(user.pseudo);
      expect(db.email).not.toBe(user.email);
      expect(db.firstName).not.toBe(user.firstName);

      await agents.admin.get(`${BASE}/${user.id}`).expect(404);
      // Searched by its CURRENT pseudo: only the deletedAt filter can hide it.
      const page = await list({ search: db.pseudo }).expect(200);
      expect(page.body.total).toBe(0);
    });

    it('closes the open session and refuses a new login', async () => {
      const id = await register('session');
      const agent = await login('session');
      await agent.get('/api/users/me').expect(200);

      await remove(id).expect(204);

      await agent.get('/api/users/me').expect(401);
      await request(server())
        .post('/api/auth/login')
        .send({ email: emailOf('session'), password: PASSWORD })
        .expect(401);
    });

    it('409 for their own account, nothing changes', async () => {
      const before = await dbUser(ids.admin);
      await remove(ids.admin).expect(409);
      expect(await dbUser(ids.admin)).toEqual(before);
    });

    it('409 for the only OWNER of an open casino, nothing changes', async () => {
      const user = await createUser();
      const casino = await createCasino();
      await prisma.membership.create({
        data: {
          userId: user.id,
          casinoId: casino.id,
          role: CasinoRole.OWNER,
        },
      });

      await remove(user.id).expect(409);

      expect(await dbUser(user.id)).toEqual(user);
      expect(
        await prisma.membership.count({ where: { userId: user.id } }),
      ).toBe(1);
    });

    it('409 for a player at a table (SEATED), nothing changes', async () => {
      const user = await createUser();
      const casino = await createCasino();
      const table = await prisma.pokerTable.create({
        data: {
          casinoId: casino.id,
          name: 'Table 1',
          variant: PokerVariant.TEXAS_HOLDEM,
          smallBlind: 1,
          bigBlind: 2,
          maxSeats: 6,
          seats: { create: { seatNumber: 1 } },
        },
        include: { seats: true },
      });
      const reservation = await prisma.reservation.create({
        data: {
          userId: user.id,
          seatId: table.seats[0].id,
          status: ReservationStatus.SEATED,
          arrivalAt: new Date(),
          seatedAt: new Date(),
        },
      });

      await remove(user.id).expect(409);

      expect(await dbUser(user.id)).toEqual(user);
      expect(
        await prisma.reservation.findUniqueOrThrow({
          where: { id: reservation.id },
        }),
      ).toEqual(reservation);
    });

    it('404 for an unknown user', async () => {
      await remove(randomUUID()).expect(404);
    });

    it('404 for an already deleted user, nothing changes', async () => {
      const before = await dbUser(goneId);
      await remove(goneId).expect(404);
      expect(await dbUser(goneId)).toEqual(before);
    });

    it('400 for a malformed id', async () => {
      await remove('not-a-uuid').expect(400);
    });
  });
});
