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
import request from 'supertest';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.config';
import { PrismaService } from '../src/prisma/prisma.service';
import { MailService } from '../src/mail/mail.service';
import {
  deletedEmail,
  exportedEmail,
  updatedEmail,
} from '../src/mail/utils/mail.templates';

/*
 * Emails RGPD dans la langue de l'utilisateur (#15), écrit à partir du ticket.
 * Le front envoie `Accept-Language: <langue du site>` à chaque appel. L'email
 * d'export, de modification et de suppression part dans CETTE langue :
 *  - fr, en, de reconnus, la région ignorée (de-CH -> de) ;
 *  - un en-tête complet de navigateur : la première langue supportée ;
 *  - absent ou non supporté : anglais, et la route répond normalement.
 * On compare le SUJET à celui du template de la langue attendue : le sujet ne
 * contient pas de date, il est donc fixe pour une langue donnée.
 */

type Lang = 'fr' | 'en' | 'de';

// [en-tête envoyé, langue attendue de l'email]
const CASES: [string | undefined, Lang][] = [
  ['fr', 'fr'],
  ['en', 'en'],
  ['de', 'de'],
  ['DE', 'de'],
  ['de-CH,de;q=0.9,en;q=0.8', 'de'],
  ['it-CH,it;q=0.9,fr;q=0.8', 'fr'],
  ['it', 'en'],
  [undefined, 'en'],
];

describe('GDPR emails in the user language (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let send: jest.SpiedFunction<MailService['send']>;

  const PASSWORD = 'Correct-Horse-9-Battery!';
  const prefix = `l${Date.now().toString(36)}`;
  let n = 0;
  const userIds: string[] = [];

  const server = () => app.getHttpServer();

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

  // Ajoute l'en-tête seulement s'il est donné : supertest n'en envoie aucun par défaut.
  const withLang = (req: request.Test, header: string | undefined) =>
    header === undefined ? req : req.set('Accept-Language', header);

  const waitForSends = async (count: number, ms = 2000) => {
    const end = Date.now() + ms;
    while (send.mock.calls.length < count && Date.now() < end)
      await new Promise((r) => setTimeout(r, 20));
  };

  // Le sujet du seul email envoyé, après avoir vérifié qu'il est seul et bien adressé.
  const onlySubjectTo = async (to: string) => {
    await waitForSends(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe(to);
    return send.mock.calls[0][1];
  };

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
    await prisma?.user.deleteMany({ where: { id: { in: userIds } } });
    await app?.close();
  });

  describe('export', () => {
    it.each(CASES)('%s -> email en %s', async (header, lang) => {
      const me = await newUser();
      await withLang(me.agent.get('/api/users/me/export'), header).expect(200);
      expect(await onlySubjectTo(me.email)).toBe(
        exportedEmail(new Date(), lang).subject,
      );
    });
  });

  describe('modification', () => {
    it.each(CASES)('%s -> email en %s', async (header, lang) => {
      const me = await newUser();
      await withLang(me.agent.patch('/api/users/me'), header)
        .send({ lastName: 'Dupont' })
        .expect(200);
      expect(await onlySubjectTo(me.email)).toBe(
        updatedEmail(['lastName'], new Date(), lang).subject,
      );
    });

    it('les noms des champs sont dans la langue de l’email', async () => {
      const me = await newUser();
      await me.agent
        .patch('/api/users/me')
        .set('Accept-Language', 'de')
        .send({ firstName: 'Bea' })
        .expect(200);
      await waitForSends(1);
      const [, , text] = send.mock.calls[0];
      expect(text.toLowerCase()).not.toContain('first name');
      expect(text).not.toContain('firstName');
      expect(text).not.toContain('Bea');
    });
  });

  describe('suppression', () => {
    it.each(CASES)('%s -> email en %s', async (header, lang) => {
      const me = await newUser();
      await withLang(me.agent.delete('/api/users/me'), header)
        .send({ password: PASSWORD })
        .expect(204);
      expect(await onlySubjectTo(me.email)).toBe(
        deletedEmail(new Date(), lang).subject,
      );
    });
  });

  describe('la langue ne change rien d’autre', () => {
    it("un en-tête invalide ne fait pas échouer la route", async () => {
      const me = await newUser();
      await me.agent
        .get('/api/users/me/export')
        .set('Accept-Language', ';;,,q=abc')
        .expect(200);
      expect(await onlySubjectTo(me.email)).toBe(
        exportedEmail(new Date(), 'en').subject,
      );
    });

    it("une requête refusée n'envoie rien, quelle que soit la langue", async () => {
      const me = await newUser();
      await me.agent
        .delete('/api/users/me')
        .set('Accept-Language', 'de')
        .send({ password: 'Wrong-Password-1!' })
        .expect(403);
      await new Promise((r) => setTimeout(r, 300));
      expect(send).not.toHaveBeenCalled();
    });

    it("400 : une modification refusée n'envoie rien", async () => {
      const me = await newUser();
      await me.agent
        .patch('/api/users/me')
        .set('Accept-Language', 'de')
        .send({ firstName: null })
        .expect(400);
      await new Promise((r) => setTimeout(r, 300));
      expect(send).not.toHaveBeenCalled();
    });

    // sans agent : aucun cookie de session
    const anonymous: [string, () => request.Test][] = [
      ['export', () => request(server()).get('/api/users/me/export')],
      ['modification', () => request(server()).patch('/api/users/me').send({ firstName: 'Bea' })],
      ['suppression', () => request(server()).delete('/api/users/me').send({ password: PASSWORD })],
    ];

    it.each(anonymous)("401 : %s sans session n'envoie rien", async (_label, call) => {
      await call().set('Accept-Language', 'de').expect(401);
      await new Promise((r) => setTimeout(r, 300));
      expect(send).not.toHaveBeenCalled();
    });

    it('deux utilisateurs en même temps, chacun dans sa langue', async () => {
      const [a, b] = await Promise.all([newUser(), newUser()]);
      await Promise.all([
        a.agent.get('/api/users/me/export').set('Accept-Language', 'fr').expect(200),
        b.agent.get('/api/users/me/export').set('Accept-Language', 'de').expect(200),
      ]);
      await waitForSends(2);
      const subjectTo = (to: string) =>
        send.mock.calls.find(([dest]) => dest === to)?.[1];
      expect(subjectTo(a.email)).toBe(exportedEmail(new Date(), 'fr').subject);
      expect(subjectTo(b.email)).toBe(exportedEmail(new Date(), 'de').subject);
    });
  });
});
