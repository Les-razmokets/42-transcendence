import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  afterAll,
  jest,
} from '@jest/globals';
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/users/users.service';
import { COOKIE_NAME } from '../src/auth/utils/cookie';
import { CasinoRole, Role } from '../src/generated/prisma/client';

/*
 * GET /api/auth/session, end to end. Written from the ticket BEFORE the code.
 *
 * Why the route exists: the front asks "is someone logged in?" on every page
 * load. GET /users/me answers 401 when nobody is, and the browser logs every
 * 4xx in red in the console (eval sheet: no errors in the console). "Logged
 * out" is a normal state, not an error.
 *
 * Rules under test:
 *  - public: works with no cookie at all;
 *  - valid session -> 200 { user }, user = EXACTLY what GET /users/me returns
 *    (same keys, same values, memberships included, role read from the DB);
 *  - no / empty / invalid / expired / forged cookie, deleted or removed user
 *    -> 200 { user: null }, NEVER 401, always the same body (no hint about the
 *    cause);
 *  - the body is always an object with exactly one key, `user`;
 *  - the route never touches the cookie (decision: no clearCookie on a dead
 *    session, a GET has no side effect);
 *  - a REAL failure (DB down) is NOT reported as "logged out": 500;
 *  - GET /users/me is unchanged (still 401 without a session).
 *
 * Run: docker compose run --build --rm backend npm run test:e2e -- auth.session
 */

const PASSWORD = 'Correct-Horse-9-Battery!';
const TAG = 'auth-session-e2e';
const ME = {
  pseudo: 'sessme',
  email: 'auth.session.me@example.com',
  firstName: 'Sam',
  lastName: 'Session',
};
const OTHER = {
  pseudo: 'sessother',
  email: 'auth.session.other@example.com',
  firstName: 'Otto',
  lastName: 'Autre',
};
const EMAILS = [ME.email, OTHER.email];
const LOGGED_OUT = { user: null };

describe('GET /api/auth/session (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let users: UsersService;
  let jwt: JwtService;
  let meId: string;
  let otherId: string;

  const server = () => app.getHttpServer();
  const session = () => request(server()).get('/api/auth/session');
  const sessionWithCookie = (value: string) =>
    session().set('Cookie', `${COOKIE_NAME}=${value}`);

  const register = async (u: typeof ME) => {
    const res = await request(server())
      .post('/api/auth/register')
      .send({ birthDate: '1990-01-01', password: PASSWORD, ...u })
      .expect(201);
    return (res.body as { id: string }).id;
  };

  // reads the token from the Set-Cookie header of a real login
  const loginToken = async (email: string) => {
    const res = await request(server())
      .post('/api/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const raw = res.headers['set-cookie'] as unknown as string[];
    const cookie = raw.find((c) => c.startsWith(`${COOKIE_NAME}=`))!;
    return cookie.split(';')[0].slice(COOKIE_NAME.length + 1);
  };

  const meBody = async (token: string) =>
    (
      await request(server())
        .get('/api/users/me')
        .set('Cookie', `${COOKIE_NAME}=${token}`)
        .expect(200)
    ).body as unknown;

  const cleanUp = async () => {
    await prisma.membership.deleteMany({
      where: { casino: { name: { startsWith: TAG } } },
    });
    await prisma.casino.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    users = app.get(UsersService);
    jwt = app.get(JwtService, { strict: false });
  });

  beforeEach(async () => {
    await cleanUp();
    meId = await register(ME);
    otherId = await register(OTHER);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await cleanUp();
    await app.close();
  });

  // ================================================================ logged in
  describe('valid session -> 200 { user }', () => {
    it('returns 200 with the logged-in user', async () => {
      const token = await loginToken(ME.email);
      const res = await sessionWithCookie(token).expect(200);

      expect(res.body).toMatchObject({
        user: { id: meId, pseudo: ME.pseudo, email: ME.email },
      });
    });

    it('user is EXACTLY what GET /users/me returns (same keys, same values)', async () => {
      const token = await loginToken(ME.email);
      const res = await sessionWithCookie(token).expect(200);

      expect(res.body).toStrictEqual({ user: await meBody(token) });
    });

    it('memberships are included, like in /users/me', async () => {
      const casino = await prisma.casino.create({
        data: {
          name: `${TAG} casino`,
          city: 'Lausanne',
          address: `${TAG} street`,
        },
      });
      await prisma.membership.create({
        data: { userId: meId, casinoId: casino.id, role: CasinoRole.FLOOR },
      });
      const token = await loginToken(ME.email);

      const res = await sessionWithCookie(token).expect(200);

      expect(
        (res.body as { user: { memberships: unknown[] } }).user.memberships,
      ).toEqual([
        { casinoId: casino.id, casinoName: `${TAG} casino`, role: 'FLOOR' },
      ]);
      expect(res.body).toStrictEqual({ user: await meBody(token) });
    });

    it("the caller's own data, never another user's", async () => {
      const token = await loginToken(OTHER.email);
      const res = await sessionWithCookie(token).expect(200);

      expect((res.body as { user: { id: string } }).user.id).toBe(otherId);
    });

    it('the role comes from the DB: changed after login, the NEW role is returned', async () => {
      const token = await loginToken(ME.email);
      await prisma.user.update({
        where: { id: meId },
        data: { role: Role.ADMIN },
      });

      const res = await sessionWithCookie(token).expect(200);

      expect((res.body as { user: { role: string } }).user.role).toBe('ADMIN');
    });

    it('never leaks the password hash', async () => {
      const token = await loginToken(ME.email);
      const res = await sessionWithCookie(token).expect(200);
      const text = JSON.stringify(res.body);

      expect(text).not.toContain('passwordHash');
      expect(text).not.toContain('$argon2');
      expect(text).not.toContain(PASSWORD);
    });

    it('the body has exactly one key, user', async () => {
      const token = await loginToken(ME.email);
      const res = await sessionWithCookie(token).expect(200);

      expect(Object.keys(res.body as object)).toEqual(['user']);
    });

    it('does not touch the cookie (no Set-Cookie)', async () => {
      const token = await loginToken(ME.email);
      const res = await sessionWithCookie(token).expect(200);

      expect(res.headers['set-cookie']).toBeUndefined();
    });
  });

  // =============================================================== logged out
  describe('nobody logged in -> 200 { user: null }, never 401', () => {
    const signed = (
      payload: object,
      options: Parameters<JwtService['signAsync']>[1] = {},
    ) =>
      jwt.signAsync(
        { sub: meId, role: Role.USER, jti: 'e2e-session', ...payload },
        options,
      );

    // Each case sends its request and resolves to the response.
    const cases: [string, () => Promise<request.Response>][] = [
      ['no cookie (the route is public)', async () => session()],
      ['empty cookie', async () => sessionWithCookie('')],
      ['garbage token', async () => sessionWithCookie('not.a.token')],
      [
        'cookie-parser JSON cookie (j:...) is an object, not a string',
        async () => sessionWithCookie(encodeURIComponent('j:{"a":1}')),
      ],
      [
        'token signed with another secret',
        async () =>
          sessionWithCookie(
            await new JwtService({
              secret: 'another-secret-entirely-0123456789abcdef',
            }).signAsync({ sub: meId, role: Role.USER, jti: 'e2e-session' }),
          ),
      ],
      [
        'expired token',
        async () => sessionWithCookie(await signed({}, { expiresIn: -10 })),
      ],
      [
        'token with another algorithm (the algorithm is pinned)',
        async () => sessionWithCookie(await signed({}, { algorithm: 'HS384' })),
      ],
      [
        'payload edited without re-signing',
        async () => {
          const [h, b, s] = (await loginToken(ME.email)).split('.');
          const body = JSON.parse(Buffer.from(b, 'base64url').toString('utf8'));
          const forged = Buffer.from(
            JSON.stringify({ ...body, sub: otherId, role: Role.ADMIN }),
          ).toString('base64url');
          return sessionWithCookie(`${h}.${forged}.${s}`);
        },
      ],
      [
        'unsigned token (alg: none)',
        async () => {
          const [, b] = (await loginToken(ME.email)).split('.');
          const header = Buffer.from(
            JSON.stringify({ alg: 'none', typ: 'JWT' }),
          ).toString('base64url');
          return sessionWithCookie(`${header}.${b}.`);
        },
      ],
      [
        'user deleted after login (deletedAt set)',
        async () => {
          const token = await loginToken(ME.email);
          await prisma.user.update({
            where: { id: meId },
            data: { deletedAt: new Date() },
          });
          return sessionWithCookie(token);
        },
      ],
      [
        'user removed from the database after login',
        async () => {
          const token = await loginToken(ME.email);
          await prisma.user.delete({ where: { id: meId } });
          return sessionWithCookie(token);
        },
      ],
    ];

    // Every case is checked against the SAME exact body: no hint about the cause.
    it.each(cases)('%s -> 200 { user: null }', async (_label, send) => {
      const res = await send();
      expect(res.status).toBe(200);
      expect(res.body).toStrictEqual(LOGGED_OUT);
    });

    it.each(cases)(
      '%s -> the cookie is left alone (no Set-Cookie)',
      async (_label, send) => {
        const res = await send();
        expect(res.headers['set-cookie']).toBeUndefined();
      },
    );
  });

  // ================================================================ lifecycle
  describe('cookie lifecycle', () => {
    it('login -> { user } -> logout -> { user: null }', async () => {
      const agent = request.agent(server());
      await agent.get('/api/auth/session').expect(200, LOGGED_OUT);
      await agent
        .post('/api/auth/login')
        .send({ email: ME.email, password: PASSWORD })
        .expect(200);
      const logged = await agent.get('/api/auth/session').expect(200);
      expect((logged.body as { user: { id: string } }).user.id).toBe(meId);

      await agent.post('/api/auth/logout').expect(204);

      await agent.get('/api/auth/session').expect(200, LOGGED_OUT);
    });
  });

  // =========================================================== real failures
  describe('a real failure is NOT "logged out"', () => {
    it('DB down while checking the session -> 500, not { user: null }', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const token = await loginToken(ME.email);
      jest.spyOn(users, 'findById').mockRejectedValue(new Error('db down'));

      const res = await sessionWithCookie(token);

      expect(res.status).toBe(500);
      expect(res.body).not.toEqual(LOGGED_OUT);
    });

    it('DB down while reading the profile -> 500, not { user: null }', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const token = await loginToken(ME.email);
      jest.spyOn(users, 'me').mockRejectedValue(new Error('db down'));

      const res = await sessionWithCookie(token);

      expect(res.status).toBe(500);
      expect(res.body).not.toEqual(LOGGED_OUT);
    });
  });

  // ============================================================== unchanged
  describe('GET /users/me is unchanged', () => {
    it('still 401 without a session', async () => {
      await request(server()).get('/api/users/me').expect(401);
    });

    it('still 200 with a session', async () => {
      const token = await loginToken(ME.email);
      await request(server())
        .get('/api/users/me')
        .set('Cookie', `${COOKIE_NAME}=${token}`)
        .expect(200);
    });
  });
});
