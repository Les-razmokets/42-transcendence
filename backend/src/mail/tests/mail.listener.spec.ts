import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { MailListener } from '../mail.listener';
import { MailService } from '../mail.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';

/*
 * Écrit à partir du ticket, pas du code. Après le commit, chaque opération RGPD
 * émet un événement et l'utilisateur reçoit UN email :
 *  - user.exported { userId, email, at }
 *  - user.updated  { userId, email, fields, at }
 *  - user.deleted  { userId, cancelledIds, expiredIds, email, at }
 *    (email = l'adresse d'AVANT l'anonymisation)
 * Un échec d'envoi est logué (userId, jamais l'adresse) et jamais relancé.
 * L'événement passe par le VRAI EventEmitter2 : les noms @OnEvent sont testés.
 */
describe('MailListener', () => {
  let app: INestApplication;
  let emitter: EventEmitter2;
  let logError: jest.SpiedFunction<Logger['error']>;
  const send =
    jest.fn<(to: string, subject: string, text: string) => Promise<unknown>>();

  const AT = new Date('2026-12-14T09:30:00.000Z');
  const EMAIL = 'alice.martin@gmail.com';

  const exported = () =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_EXPORTED, {
      userId: 'u-1',
      email: EMAIL,
      at: AT,
    });
  const updated = (fields: string[]) =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_UPDATED, {
      userId: 'u-1',
      email: EMAIL,
      fields,
      at: AT,
    });
  const deleted = () =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_DELETED, {
      userId: 'u-1',
      cancelledIds: ['r-1'],
      expiredIds: [],
      email: EMAIL,
      at: AT,
    });

  // tout ce qui est logué, en une chaîne
  const logged = () => JSON.stringify(logError.mock.calls);

  beforeEach(async () => {
    send.mockReset().mockResolvedValue({});
    logError = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [MailListener, { provide: MailService, useValue: { send } }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    emitter = app.get(EventEmitter2);
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  describe('un email par opération, à la bonne adresse', () => {
    it.each([
      ['user.exported', () => exported()],
      ['user.updated', () => updated(['firstName'])],
      ['user.deleted', () => deleted()],
    ])(
      '%s : exactement un envoi, à l’adresse de l’événement',
      async (_n, fire) => {
        await fire();
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0]).toBe(EMAIL);
      },
    );

    it('les trois opérations donnent trois sujets différents', async () => {
      await exported();
      await updated(['phone']);
      await deleted();
      const subjects = send.mock.calls.map(([, subject]) => subject);
      expect(new Set(subjects).size).toBe(3);
    });

    it('la modification nomme les champs reçus dans l’événement', async () => {
      await updated(['firstName', 'phone']);
      const text = send.mock.calls[0][2].toLowerCase();
      expect(text).toContain('first name');
      expect(text).toContain('phone');
      expect(text).not.toContain('last name');
    });

    it("le texte ne contient pas l'adresse elle-même (pas de donnée inutile)", async () => {
      await exported();
      expect(send.mock.calls[0][2]).not.toContain(EMAIL);
    });
  });

  describe('un échec ne casse rien', () => {
    it.each([
      ['user.exported', () => exported()],
      ['user.updated', () => updated(['pseudo'])],
      ['user.deleted', () => deleted()],
    ])(
      '%s : SMTP en panne -> pas d’exception, une erreur loguée',
      async (_n, fire) => {
        send.mockRejectedValueOnce(
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNECTION',
          }),
        );

        await expect(fire()).resolves.not.toThrow();
        expect(logError).toHaveBeenCalledTimes(1);
        expect(logged()).toContain('u-1');
      },
    );

    it("le log ne contient jamais l'adresse, même si l'erreur SMTP la cite", async () => {
      send.mockRejectedValueOnce(
        Object.assign(new Error(`550 mailbox unavailable <${EMAIL}>`), {
          code: 'EENVELOPE',
        }),
      );

      await deleted();

      expect(logged()).not.toContain(EMAIL);
      expect(logged()).toContain('EENVELOPE');
    });

    it("une erreur qui n'est pas une Error (throw d'une chaîne) est aussi absorbée", async () => {
      send.mockImplementationOnce(() => Promise.reject(`boom ${EMAIL}`));

      await expect(exported()).resolves.not.toThrow();
      expect(logError).toHaveBeenCalledTimes(1);
      expect(logged()).not.toContain(EMAIL);
    });

    it('un échec sur un email ne bloque pas le suivant', async () => {
      send.mockRejectedValueOnce(new Error('down'));
      await exported();
      await deleted();
      expect(send).toHaveBeenCalledTimes(2);
    });
  });
});
