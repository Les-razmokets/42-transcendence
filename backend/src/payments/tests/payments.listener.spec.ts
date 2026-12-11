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
import { PaymentsListener } from '../payments.listener';
import { PaymentsService } from '../payments.service';
import { DOMAIN_EVENTS } from '../../common/domain-events';

/*
 * Écrit à partir du ticket RGPD, pas du code. Sur user.deleted
 * { userId, cancelledIds, expiredIds } (émis après le commit) :
 *  - refundIfOrphan pour CHAQUE réservation annulée ;
 *  - cancelIntents pour les réservations expirées ;
 *  - un échec Stripe est logué, jamais relancé, et n'empêche pas les autres
 *    appels (le scheduler réessaiera les remboursements).
 * L'événement passe par le VRAI EventEmitter2 : le nom @OnEvent est testé aussi.
 */
describe('PaymentsListener (user.deleted)', () => {
  let app: INestApplication;
  let emitter: EventEmitter2;
  const refundIfOrphan = jest.fn<(where: unknown) => Promise<unknown>>();
  const cancelIntents = jest.fn<(ids: string[]) => Promise<number>>();

  const userDeleted = (cancelledIds: string[], expiredIds: string[]) =>
    emitter.emitAsync(DOMAIN_EVENTS.USER_DELETED, {
      userId: 'u-1',
      cancelledIds,
      expiredIds,
    });

  const refundedIds = () =>
    refundIfOrphan.mock.calls.map(
      ([where]) => (where as { reservationId?: string }).reservationId,
    );
  const intentIds = () => cancelIntents.mock.calls.flatMap(([ids]) => ids);

  beforeEach(async () => {
    refundIfOrphan.mockReset().mockResolvedValue(undefined);
    cancelIntents.mockReset().mockResolvedValue(0);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});

    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        PaymentsListener,
        {
          provide: PaymentsService,
          useValue: { refundIfOrphan, cancelIntents },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    emitter = app.get(EventEmitter2);
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  it('rembourse chaque réservation annulée, une fois chacune', async () => {
    await userDeleted(['r-1', 'r-2', 'r-3'], []);
    expect(refundedIds().sort()).toEqual(['r-1', 'r-2', 'r-3']);
  });

  it('annule les intents de toutes les réservations expirées', async () => {
    await userDeleted([], ['p-1', 'p-2']);
    expect(intentIds().sort()).toEqual(['p-1', 'p-2']);
  });

  it('ne mélange pas les deux listes', async () => {
    await userDeleted(['r-1'], ['p-1']);
    expect(refundedIds()).toEqual(['r-1']);
    expect(intentIds()).toEqual(['p-1']);
  });

  it("n'appelle pas Stripe quand il n'y a rien à faire", async () => {
    await userDeleted([], []);
    expect(refundIfOrphan).not.toHaveBeenCalled();
    expect(intentIds()).toEqual([]);
  });

  it('un remboursement raté ne bloque pas les suivants ni les intents', async () => {
    refundIfOrphan.mockImplementation(async (where) => {
      if ((where as { reservationId: string }).reservationId === 'r-1')
        throw new Error('stripe down');
      return undefined;
    });

    await expect(userDeleted(['r-1', 'r-2'], ['p-1'])).resolves.toBeDefined();

    expect(refundedIds().sort()).toEqual(['r-1', 'r-2']);
    expect(intentIds()).toEqual(['p-1']);
  });

  it('un échec de cancelIntents est logué, pas relancé', async () => {
    cancelIntents.mockRejectedValue(new Error('stripe down'));
    await expect(userDeleted(['r-1'], ['p-1'])).resolves.toBeDefined();
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('un remboursement raté est logué', async () => {
    refundIfOrphan.mockRejectedValue(new Error('stripe down'));
    await userDeleted(['r-1'], []);
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  it('ne réagit pas aux autres événements', async () => {
    await emitter.emitAsync(DOMAIN_EVENTS.SESSION_ENDED, {
      userId: 'u-1',
      sessionId: 's-1',
    });
    expect(refundIfOrphan).not.toHaveBeenCalled();
    expect(cancelIntents).not.toHaveBeenCalled();
  });
});
