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
import { Test } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { MailService } from '../src/mail/mail.service';
import { CasinoRole } from '../src/generated/prisma/client';

/*
 * Emails de confirmation RGPD, écrit à partir du ticket, pas du code.
 * Chaque opération réussie sur ses données envoie UN email à l'utilisateur :
 *  - GET /users/me/export  -> à son adresse ;
 *  - PATCH /users/me       -> à son adresse, nomme les champs changés, jamais leurs valeurs ;
 *  - DELETE /users/me      -> à l'adresse d'AVANT l'anonymisation.
 * Une requête refusée (400, 401, 403, 409) n'envoie rien.
 * Un serveur SMTP en panne ne fait échouer aucune des trois routes.
 * Aucun vrai serveur SMTP : MailService.send est espionné.
 */

describe('GDPR confirmation emails (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let send: jest.SpiedFunction<MailService['send']>;

  const PASSWORD = 'Correct-Horse-9-Battery!';
  const prefix = `m${Date.now().toString(36)}`;
  let n = 0;
  // ids de tous les comptes créés : un pseudo supprimé est anonymisé, le
  // nettoyage ne peut pas les retrouver par préfixe
  const userIds: string[] = [];
  const casinoIds: string[] = [];

  const server = () => app.getHttpServer();

  // Crée un compte et renvoie un agent connecté (session fraîche).
  const newUser = async () => {
    const tag = `${prefix}-${n++}`;
    const u = { pseudo: tag, email: `${tag}@example.com` };
    const res = await request(server())
      .post('/api/auth/register')
      .send({
        firstName: 'Alice',
        lastName: 'Martin',
        birthDate: '1990-05-17',
        phone: '+41791234567',
        password: PASSWORD,
        ...u,
      })
      .expect(201);
    userIds.push(res.body.id);
    const agent = request.agent(server());
    await agent
      .post('/api/auth/login')
      .send({ email: u.email, password: PASSWORD })
      .expect(200);
    return { id: res.body.id as string, ...u, agent };
  };

  // L'email part après la réponse (emit n'attend pas) : on attend un peu.
  const waitForSends = async (count: number, ms = 2000) => {
    const end = Date.now() + ms;
    while (send.mock.calls.length < count && Date.now() < end)
      await new Promise((r) => setTimeout(r, 20));
  };
  // Pour vérifier qu'il n'y a RIEN : laisser le temps à un envoi éventuel.
  const settle = () => new Promise((r) => setTimeout(r, 300));

  const sentTo = (to: string) =>
    send.mock.calls.filter(([dest]) => dest === to);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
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
    await prisma.membership.deleteMany({
      where: { casinoId: { in: casinoIds } },
    });
    await prisma.casino.deleteMany({ where: { id: { in: casinoIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  describe('export', () => {
    it('un export envoie exactement un email, à son adresse', async () => {
      const me = await newUser();
      await me.agent.get('/api/users/me/export').expect(200);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0]).toBe(me.email);
    });

    it("l'email ne contient pas les données exportées", async () => {
      const me = await newUser();
      await me.agent.get('/api/users/me/export').expect(200);
      await waitForSends(1);

      const [, , text] = send.mock.calls[0];
      expect(text).not.toContain('Alice');
      expect(text).not.toContain('Martin');
      expect(text).not.toContain('791234567');
      expect(text).not.toContain(me.pseudo);
    });

    it("sans session (401) : pas d'email", async () => {
      await request(server()).get('/api/users/me/export').expect(401);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('modification', () => {
    it('une modification envoie exactement un email qui nomme les champs changés', async () => {
      const me = await newUser();
      await me.agent
        .patch('/api/users/me')
        .send({ firstName: 'Bob', phone: null })
        .expect(200);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      const [to, , text] = send.mock.calls[0];
      expect(to).toBe(me.email);
      expect(text.toLowerCase()).toContain('first name');
      expect(text.toLowerCase()).toContain('phone');
      expect(text.toLowerCase()).not.toContain('last name');
    });

    it('ni les anciennes ni les nouvelles valeurs ne sont dans l’email', async () => {
      const me = await newUser();
      await me.agent
        .patch('/api/users/me')
        .send({ firstName: 'Bobby', pseudo: `${me.pseudo}x` })
        .expect(200);
      await waitForSends(1);

      const [, , text] = send.mock.calls[0];
      for (const value of ['Alice', 'Bobby', me.pseudo]) {
        expect(text).not.toContain(value);
      }
    });

    it.each([
      ['corps vide', {}],
      ['champ invalide', { phone: 'hello' }],
      ['champ interdit', { email: 'x@example.com' }],
      ['null sur un champ obligatoire', { firstName: null }],
    ])("refusée (400, %s) : pas d'email", async (_label, body) => {
      const me = await newUser();
      await me.agent.patch('/api/users/me').send(body).expect(400);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });

    it("pseudo déjà pris (409) : pas d'email", async () => {
      const me = await newUser();
      const other = await newUser();
      await me.agent
        .patch('/api/users/me')
        .send({ pseudo: other.pseudo })
        .expect(409);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('suppression', () => {
    it("une suppression envoie exactement un email, à l'adresse d'origine", async () => {
      const me = await newUser();
      await me.agent
        .delete('/api/users/me')
        .send({ password: PASSWORD })
        .expect(204);
      await waitForSends(1);
      await settle();

      expect(send).toHaveBeenCalledTimes(1);
      const [to] = send.mock.calls[0];
      expect(to).toBe(me.email);
      expect(to).not.toMatch(/deleted-|example\.invalid/);
      // et en base, l'adresse est bien anonymisée
      const row = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
      expect(row.email).not.toBe(me.email);
    });

    it("mauvais mot de passe (403) : pas d'email", async () => {
      const me = await newUser();
      await me.agent
        .delete('/api/users/me')
        .send({ password: 'Wrong-Password-1!' })
        .expect(403);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });

    it("seul OWNER d'un casino (409) : pas d'email", async () => {
      const me = await newUser();
      const casino = await prisma.casino.create({
        data: { name: `${prefix}-c`, city: 'Test', address: `${prefix}-a` },
      });
      casinoIds.push(casino.id);
      await prisma.membership.create({
        data: { userId: me.id, casinoId: casino.id, role: CasinoRole.OWNER },
      });

      await me.agent
        .delete('/api/users/me')
        .send({ password: PASSWORD })
        .expect(409);
      await settle();
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('SMTP en panne', () => {
    beforeEach(() => {
      send.mockRejectedValue(
        Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNECTION',
        }),
      );
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    });

    it("l'export répond quand même 200", async () => {
      const me = await newUser();
      await me.agent.get('/api/users/me/export').expect(200);
      await waitForSends(1);
    });

    it('la modification répond quand même 200 et est enregistrée', async () => {
      const me = await newUser();
      await me.agent
        .patch('/api/users/me')
        .send({ lastName: 'Dupont' })
        .expect(200);
      await waitForSends(1);
      const row = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
      expect(row.lastName).toBe('Dupont');
    });

    it('la suppression répond quand même 204 et le compte est anonymisé', async () => {
      const me = await newUser();
      await me.agent
        .delete('/api/users/me')
        .send({ password: PASSWORD })
        .expect(204);
      await waitForSends(1);
      const row = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
      expect(row.deletedAt).not.toBeNull();
    });
  });
});
