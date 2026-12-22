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
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { MailService } from '../src/mail/mail.service';
import { Role } from '../src/generated/prisma/client';
import {
  adminUpdatedEmail,
  deletedEmail,
} from '../src/mail/utils/mail.templates';

/*
 * Emails quand un admin touche à un compte (#16), écrit à partir du ticket.
 *  - PATCH /admin/users/:id réussi -> UN email à l'utilisateur modifié (pas à
 *    l'admin), qui dit qu'un administrateur a modifié son compte et nomme les
 *    champs changés (rôle compris), jamais leurs valeurs ;
 *  - cet email est TOUJOURS en anglais : la requête vient du navigateur de
 *    l'admin, sa langue n'est pas celle de l'utilisateur ;
 *  - DELETE /admin/users/:id envoie déjà l'email de suppression : en anglais
 *    aussi, pour la même raison ;
 *  - une requête refusée (400, 401, 403, 404, 409) n'envoie rien.
 */

describe('Admin edits send an email to the user (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let send: jest.SpiedFunction<MailService['send']>;

  const BASE = '/api/admin/users';
  const PASSWORD = 'Correct-Horse-9-Battery!';
  const prefix = `e${Date.now().toString(36)}`;
  let n = 0;
  const userIds: string[] = [];

  let adminId: string;
  let admin: ReturnType<typeof request.agent>;

  const server = () => app.getHttpServer();

  const register = async () => {
    const tag = `${prefix}-${n++}`;
    const email = `${tag}@example.com`;
    const res = await request(server())
      .post('/api/auth/register')
      .send({
        firstName: 'Alice',
        lastName: 'Martin',
        birthDate: '1990-05-17',
        phone: '+41791234567',
        password: PASSWORD,
        pseudo: tag,
        email,
      })
      .expect(201);
    userIds.push(res.body.id);
    return { id: res.body.id as string, email };
  };

  const login = async (email: string) => {
    const agent = request.agent(server());
    await agent
      .post('/api/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return agent;
  };

  const waitForSends = async (count: number, ms = 2000) => {
    const end = Date.now() + ms;
    while (send.mock.calls.length < count && Date.now() < end)
      await new Promise((r) => setTimeout(r, 20));
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const me = await register();
    adminId = me.id;
    await prisma.user.update({
      where: { id: adminId },
      data: { role: Role.ADMIN },
    });
    admin = await login(me.email);
  });

  beforeEach(() => {
    send = jest
      .spyOn(app.get(MailService), 'send')
      .mockResolvedValue({} as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  describe('PATCH /admin/users/:id', () => {
    it("un seul email, à l'utilisateur modifié, pas à l'admin", async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ firstName: 'Bea' })
        .expect(200);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toBe(target.email);
    });

    it("c'est l'email « modifié par un administrateur », avec les champs changés", async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ firstName: 'Bea', lastName: 'Keller' })
        .expect(200);
      await waitForSends(1);

      const [, subject, text] = send.mock.calls[0];
      expect(subject).toBe(
        adminUpdatedEmail(['firstName'], new Date()).subject,
      );
      expect(text.toLowerCase()).toContain('administrator');
      expect(text.toLowerCase()).toContain('first name');
      expect(text.toLowerCase()).toContain('last name');
      expect(text.toLowerCase()).not.toContain('phone');
    });

    it('ne contient jamais les valeurs, ni anciennes ni nouvelles', async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ firstName: 'Bea', phone: '+41799999999' })
        .expect(200);
      await waitForSends(1);

      const [, , text] = send.mock.calls[0];
      for (const value of ['Bea', 'Alice', '799999999', '791234567'])
        expect(text).not.toContain(value);
    });

    it('un changement de rôle est nommé, sans le rôle en clair', async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ role: 'ADMIN' })
        .expect(200);
      await waitForSends(1);

      const [, , text] = send.mock.calls[0];
      expect(text.toLowerCase()).toContain('role');
      expect(text).not.toContain('ADMIN');
      expect(text).not.toContain('USER');
    });

    it.each(['de', 'fr'])(
      "toujours en anglais, même si l'admin a le site en %s",
      async (lang) => {
        const target = await register();
        await admin
          .patch(`${BASE}/${target.id}`)
          .set('Accept-Language', lang)
          .send({ firstName: 'Bea' })
          .expect(200);
        await waitForSends(1);

        expect(send.mock.calls[0][1]).toBe(
          adminUpdatedEmail(['firstName'], new Date()).subject,
        );
      },
    );

    describe("une requête refusée n'envoie rien", () => {
      it('400 : corps vide', async () => {
        const target = await register();
        await admin.patch(`${BASE}/${target.id}`).send({}).expect(400);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });

      it('400 : id mal formé', async () => {
        await admin
          .patch(`${BASE}/not-a-uuid`)
          .send({ firstName: 'Bea' })
          .expect(400);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });

      it('404 : utilisateur inconnu', async () => {
        await admin
          .patch(`${BASE}/${randomUUID()}`)
          .send({ firstName: 'Bea' })
          .expect(404);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });

      it('409 : un admin change son propre rôle', async () => {
        await admin
          .patch(`${BASE}/${adminId}`)
          .send({ role: 'USER' })
          .expect(409);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });

      it('401 : PATCH sans session', async () => {
        const target = await register();
        await request(server())
          .patch(`${BASE}/${target.id}`)
          .send({ firstName: 'Bea' })
          .expect(401);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });

      it('401 : DELETE sans session, le compte reste intact', async () => {
        const target = await register();
        await request(server()).delete(`${BASE}/${target.id}`).expect(401);
        await settle();
        expect(send).not.toHaveBeenCalled();
        const row = await prisma.user.findUnique({ where: { id: target.id } });
        expect(row?.deletedAt).toBeNull();
      });

      it("403 : un utilisateur qui n'est pas admin", async () => {
        const plain = await register();
        const target = await register();
        const agent = await login(plain.email);
        await agent
          .patch(`${BASE}/${target.id}`)
          .send({ firstName: 'Bea' })
          .expect(403);
        await settle();
        expect(send).not.toHaveBeenCalled();
      });
    });
  });

  // The admin form always sends the four fields: the email names only those that
  // really changed in the database, and an unchanged form sends nothing.
  describe('PATCH /admin/users/:id, body of the admin form (all four fields)', () => {
    // What register() stores: the form sends this back when nothing is touched.
    const FORM = {
      firstName: 'Alice',
      lastName: 'Martin',
      phone: '+41791234567',
      role: 'USER',
    };

    it('one field changed: the email names that field only', async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ ...FORM, firstName: 'Bea' })
        .expect(200);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      const text = send.mock.calls[0][2].toLowerCase();
      expect(text).toContain('first name');
      expect(text).not.toContain('last name');
      expect(text).not.toContain('phone');
      expect(text).not.toContain('role');
    });

    it('name and role changed: both named, nothing else', async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ ...FORM, firstName: 'Bea', role: 'ADMIN' })
        .expect(200);
      await waitForSends(1);

      const text = send.mock.calls[0][2].toLowerCase();
      expect(text).toContain('first name');
      expect(text).toContain('role');
      expect(text).not.toContain('last name');
      expect(text).not.toContain('phone');
    });

    it('nothing changed: 200, the same user, and no email', async () => {
      const target = await register();
      const res = await admin
        .patch(`${BASE}/${target.id}`)
        .send(FORM)
        .expect(200);
      await settle();

      expect(res.body).toMatchObject({ id: target.id, ...FORM });
      expect(send).not.toHaveBeenCalled();
    });

    it('the change is really saved, the untouched fields stay as they were', async () => {
      const target = await register();
      await admin
        .patch(`${BASE}/${target.id}`)
        .send({ ...FORM, lastName: 'Keller' })
        .expect(200);

      const saved = await prisma.user.findUniqueOrThrow({
        where: { id: target.id },
      });
      expect(saved).toMatchObject({ ...FORM, lastName: 'Keller' });
    });
  });

  describe('DELETE /admin/users/:id', () => {
    it("l'email de suppression part, en anglais, à l'adresse d'avant l'anonymisation", async () => {
      const target = await register();
      await admin
        .delete(`${BASE}/${target.id}`)
        .set('Accept-Language', 'de')
        .expect(204);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toBe(target.email);
      expect(send.mock.calls[0][1]).toBe(
        deletedEmail(new Date(), 'en').subject,
      );
    });
  });
});
