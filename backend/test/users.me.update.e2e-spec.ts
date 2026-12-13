import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
} from '@jest/globals';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { Role } from '../src/generated/prisma/client';

/*
 * PATCH /api/users/me (RGPD, droit de rectification), écrit à partir du ticket,
 * pas du code :
 *  - modifiables : firstName, lastName, pseudo, phone ; rien d'autre (400) ;
 *  - mêmes règles de validation qu'à l'inscription ;
 *  - corps vide : 400 ; null refusé sauf phone (null = supprimer son numéro) ;
 *  - pseudo déjà pris : 409, et rien n'est modifié ; celui d'un compte supprimé
 *    redevient libre (il est anonymisé) ;
 *  - réponse : même forme que GET /users/me ;
 *  - 401 sans cookie ou si le compte est supprimé ;
 *  - ne touche jamais aux autres utilisateurs.
 * Nettoyage par préfixe : on ne vide pas la base.
 */

const ME_KEYS = [
  'birthDate',
  'createdAt',
  'email',
  'firstName',
  'hasPassword',
  'id',
  'lastName',
  'memberships',
  'phone',
  'pseudo',
  'role',
  'updatedAt',
].sort();

describe('PATCH /api/users/me (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;

  const PASSWORD = 'Correct-Horse-9-Battery!';
  const PHONE = '+41791234567';
  const OTHER_PHONE = '+41781112233';
  // pseudo <= 20 caractères
  const prefix = `u${Date.now().toString(36)}`;
  const people = {
    me: { pseudo: `${prefix}-me`, email: `${prefix}-me@example.com` },
    other: { pseudo: `${prefix}-ot`, email: `${prefix}-ot@example.com` },
  };
  type Person = keyof typeof people;

  const ids = {} as Record<Person, string>;
  const agents = {} as Record<Person, ReturnType<typeof request.agent>>;

  const server = () => app.getHttpServer();
  const patch = (body: unknown, p: Person = 'me') =>
    agents[p].patch('/api/users/me').send(body as object);
  const dbUser = (p: Person) =>
    prisma.user.findUniqueOrThrow({ where: { id: ids[p] } });

  const register = (u: { pseudo: string; email: string }) =>
    request(server())
      .post('/api/auth/register')
      .send({
        firstName: 'Alice',
        lastName: 'Martin',
        birthDate: '1990-05-17',
        phone: PHONE,
        password: PASSWORD,
        ...u,
      })
      .expect(201);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    for (const p of Object.keys(people) as Person[]) {
      ids[p] = (await register(people[p])).body.id;
      agents[p] = request.agent(server());
      await agents[p]
        .post('/api/auth/login')
        .send({ email: people[p].email, password: PASSWORD })
        .expect(200);
    }
  });

  // Chaque test repart du même état.
  beforeEach(async () => {
    for (const p of Object.keys(people) as Person[]) {
      await prisma.user.update({
        where: { id: ids[p] },
        data: {
          pseudo: people[p].pseudo,
          firstName: 'Alice',
          lastName: 'Martin',
          phone: PHONE,
          deletedAt: null,
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({
      where: { pseudo: { startsWith: `${prefix}-` } },
    });
    await app?.close();
  });

  describe('access', () => {
    it('401 without a cookie', async () => {
      await request(server())
        .patch('/api/users/me')
        .send({ firstName: 'Bob' })
        .expect(401);
    });

    it('401 for a deleted account, and nothing changes', async () => {
      await prisma.user.update({
        where: { id: ids.me },
        data: { deletedAt: new Date() },
      });

      await patch({ firstName: 'Bob' }).expect(401);
      expect((await dbUser('me')).firstName).toBe('Alice');
    });

    it('is not swallowed by /users/:id (PATCH on a uuid is not a route)', async () => {
      await agents.me
        .patch(`/api/users/${ids.other}`)
        .send({ firstName: 'Hacked' })
        .expect(404);
      expect((await dbUser('other')).firstName).toBe('Alice');
    });
  });

  describe('successful updates', () => {
    it('updates firstName only, the rest stays', async () => {
      const res = await patch({ firstName: 'Bob' }).expect(200);

      expect(res.body.firstName).toBe('Bob');
      expect(res.body.lastName).toBe('Martin');
      expect(res.body.pseudo).toBe(people.me.pseudo);
      expect(res.body.phone).toBe(PHONE);
      const db = await dbUser('me');
      expect(db.firstName).toBe('Bob');
      expect(db.lastName).toBe('Martin');
    });

    it('updates lastName only', async () => {
      const res = await patch({ lastName: 'Dupont' }).expect(200);
      expect(res.body.lastName).toBe('Dupont');
      expect((await dbUser('me')).lastName).toBe('Dupont');
    });

    it('updates the phone only', async () => {
      const res = await patch({ phone: OTHER_PHONE }).expect(200);
      expect(res.body.phone).toBe(OTHER_PHONE);
      expect((await dbUser('me')).phone).toBe(OTHER_PHONE);
    });

    it('phone: null removes the number', async () => {
      const res = await patch({ phone: null }).expect(200);
      expect(res.body.phone).toBeNull();
      expect((await dbUser('me')).phone).toBeNull();
    });

    it('updates the pseudo', async () => {
      const res = await patch({ pseudo: `${prefix}-new` }).expect(200);
      expect(res.body.pseudo).toBe(`${prefix}-new`);
      expect((await dbUser('me')).pseudo).toBe(`${prefix}-new`);
    });

    it('the pseudo is trimmed and lowercased, like at registration', async () => {
      const res = await patch({
        pseudo: `  ${prefix.toUpperCase()}-NEW  `,
      }).expect(200);
      expect(res.body.pseudo).toBe(`${prefix}-new`);
    });

    it('names are trimmed', async () => {
      const res = await patch({ firstName: '  Bob  ' }).expect(200);
      expect(res.body.firstName).toBe('Bob');
    });

    it('updates all four fields at once', async () => {
      const res = await patch({
        firstName: 'Bob',
        lastName: 'Dupont',
        pseudo: `${prefix}-all`,
        phone: OTHER_PHONE,
      }).expect(200);

      expect(res.body).toMatchObject({
        firstName: 'Bob',
        lastName: 'Dupont',
        pseudo: `${prefix}-all`,
        phone: OTHER_PHONE,
      });
    });

    it('sending my own current pseudo is not a conflict', async () => {
      await patch({ pseudo: people.me.pseudo }).expect(200);
    });

    it('updatedAt moves forward', async () => {
      const before = (await dbUser('me')).updatedAt;
      await new Promise((r) => setTimeout(r, 10));
      const res = await patch({ firstName: 'Bob' }).expect(200);
      expect(new Date(res.body.updatedAt).getTime()).toBeGreaterThan(
        before.getTime(),
      );
    });

    it('the change shows on GET /users/me with the same cookie', async () => {
      await patch({ firstName: 'Bob' }).expect(200);
      const me = await agents.me.get('/api/users/me').expect(200);
      expect(me.body.firstName).toBe('Bob');
    });

    it('login by email still works after a pseudo change', async () => {
      await patch({ pseudo: `${prefix}-log` }).expect(200);
      await request(server())
        .post('/api/auth/login')
        .send({ email: people.me.email, password: PASSWORD })
        .expect(200);
    });
  });

  describe('response', () => {
    it('has exactly the same keys as GET /users/me', async () => {
      const res = await patch({ firstName: 'Bob' }).expect(200);
      expect(Object.keys(res.body).sort()).toEqual(ME_KEYS);
    });

    it('is identical to a GET /users/me right after', async () => {
      const res = await patch({ lastName: 'Dupont' }).expect(200);
      const me = await agents.me.get('/api/users/me').expect(200);
      expect(res.body).toEqual(me.body);
    });

    it('never leaks the hash or deletedAt', async () => {
      const res = await patch({ firstName: 'Bob' }).expect(200);
      expect(JSON.stringify(res.body)).not.toMatch(
        /argon2|passwordHash|deletedAt/,
      );
    });
  });

  describe('pseudo already taken', () => {
    it('409 when another user has it', async () => {
      await patch({ pseudo: people.other.pseudo }).expect(409);
      expect((await dbUser('me')).pseudo).toBe(people.me.pseudo);
    });

    it('409 whatever the case I type it in', async () => {
      await patch({ pseudo: people.other.pseudo.toUpperCase() }).expect(409);
    });

    it('409 and NOTHING else from the same request is saved', async () => {
      await patch({ firstName: 'Bob', pseudo: people.other.pseudo }).expect(
        409,
      );
      const db = await dbUser('me');
      expect(db.firstName).toBe('Alice');
      expect(db.pseudo).toBe(people.me.pseudo);
    });

    it('the pseudo of a really deleted account is free again (it is anonymized)', async () => {
      const gone = {
        pseudo: `${prefix}-gn`,
        email: `${prefix}-gn@example.com`,
      };
      const goneId = (await register(gone)).body.id as string;
      const agent = request.agent(server());
      await agent
        .post('/api/auth/login')
        .send({ email: gone.email, password: PASSWORD })
        .expect(200);
      await agent
        .delete('/api/users/me')
        .send({ password: PASSWORD })
        .expect(204);

      try {
        const res = await patch({ pseudo: gone.pseudo }).expect(200);
        expect(res.body.pseudo).toBe(gone.pseudo);
      } finally {
        // anonymized pseudo (deleted-<id>): the prefix cleanup can't find it
        await prisma.user.delete({ where: { id: goneId } });
      }
    });

    it('the other user is untouched', async () => {
      await patch({ pseudo: people.other.pseudo }).expect(409);
      const other = await dbUser('other');
      expect(other.pseudo).toBe(people.other.pseudo);
      expect(other.firstName).toBe('Alice');
    });
  });

  describe('400: nothing to update', () => {
    it('empty body', async () => {
      await patch({}).expect(400);
    });

    it.each(['firstName', 'lastName', 'pseudo'])(
      '%s: null is refused (only phone can be removed)',
      async (field) => {
        await patch({ [field]: null }).expect(400);
        const db = await dbUser('me');
        expect(db.firstName).toBe('Alice');
        expect(db.lastName).toBe('Martin');
        expect(db.pseudo).toBe(people.me.pseudo);
      },
    );

    it('null on a required field is refused even with a valid field next to it', async () => {
      await patch({ firstName: null, phone: OTHER_PHONE }).expect(400);
      expect((await dbUser('me')).phone).toBe(PHONE);
    });
  });

  describe('400: fields that cannot be changed here', () => {
    it.each([
      ['email', 'new@example.com'],
      ['birthDate', '1980-01-01'],
      ['role', Role.ADMIN],
      ['password', PASSWORD],
      ['passwordHash', 'x'],
      ['id', '00000000-0000-0000-0000-000000000000'],
      ['deletedAt', '2020-01-01T00:00:00.000Z'],
      ['hasPassword', false],
    ])('%s is rejected, nothing is saved', async (field, value) => {
      await patch({ firstName: 'Bob', [field]: value }).expect(400);

      const db = await dbUser('me');
      expect(db.firstName).toBe('Alice');
      expect(db.email).toBe(people.me.email);
      expect(db.role).toBe(Role.USER);
      expect(db.deletedAt).toBeNull();
      expect(db.birthDate.toISOString().slice(0, 10)).toBe('1990-05-17');
    });
  });

  describe('400: same validation rules as registration', () => {
    it.each([
      ['firstName empty', { firstName: '' }],
      ['firstName only spaces', { firstName: '   ' }],
      ['firstName too long', { firstName: 'a'.repeat(51) }],
      ['firstName not a string', { firstName: 42 }],
      ['lastName empty', { lastName: '' }],
      ['lastName too long', { lastName: 'a'.repeat(51) }],
      ['pseudo empty', { pseudo: '' }],
      ['pseudo too long', { pseudo: 'a'.repeat(21) }],
      ['pseudo with a space', { pseudo: 'bad pseudo' }],
      ['pseudo with a forbidden char', { pseudo: 'bad@pseudo' }],
      ['pseudo with the reserved OAuth prefix', { pseudo: '42abc' }],
      ['phone not a phone', { phone: 'hello' }],
      ['phone empty string', { phone: '' }],
      ['phone not a string', { phone: 41791234567 }],
    ])('%s', async (_label, body) => {
      await patch(body).expect(400);
      const db = await dbUser('me');
      expect(db.firstName).toBe('Alice');
      expect(db.lastName).toBe('Martin');
      expect(db.pseudo).toBe(people.me.pseudo);
      expect(db.phone).toBe(PHONE);
    });
  });
});
