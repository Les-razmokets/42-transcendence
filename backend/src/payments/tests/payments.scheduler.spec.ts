import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PaymentsService } from '../payments.service';
import { PaymentsScheduler } from '../utils/payments.scheduler';

describe('PaymentsScheduler', () => {
  const paymentsService = {
    refundOrphans: jest.fn(),
    cancelExpiredIntents: jest.fn(),
  };
  let scheduler: PaymentsScheduler;
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.resetAllMocks();
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const moduleRef = await Test.createTestingModule({
      providers: [
        PaymentsScheduler,
        { provide: PaymentsService, useValue: paymentsService },
      ],
    }).compile();
    scheduler = moduleRef.get(PaymentsScheduler);
    logSpy.mockClear(); // drop Nest's own "dependencies initialized" log
  });

  afterEach(() => jest.restoreAllMocks());

  it('runs the orphan refund sweep and logs the count', async () => {
    paymentsService.refundOrphans.mockResolvedValue(2);

    await scheduler.handleOrphanRefunds();

    expect(paymentsService.refundOrphans).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith('2 orphan payments processed');
  });

  it('stays silent when there is nothing to refund', async () => {
    paymentsService.refundOrphans.mockResolvedValue(0);

    await scheduler.handleOrphanRefunds();

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('never throws: a failure is logged and the next tick retries', async () => {
    paymentsService.refundOrphans.mockRejectedValue(new Error('db down'));

    await expect(scheduler.handleOrphanRefunds()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalledWith(
      'Failed to refund orphan payments',
      expect.any(Error),
    );
  });

  describe('handleExpiredIntents', () => {
    it('runs the catch-up and logs the count', async () => {
      paymentsService.cancelExpiredIntents.mockResolvedValue(1);

      await scheduler.handleExpiredIntents();

      expect(logSpy).toHaveBeenCalledWith(
        '1 expired payment intents cancelled',
      );
    });

    it('never throws: a failure is logged and the next tick retries', async () => {
      paymentsService.cancelExpiredIntents.mockRejectedValue(
        new Error('db down'),
      );

      await expect(scheduler.handleExpiredIntents()).resolves.toBeUndefined();
      expect(errorSpy).toHaveBeenCalledWith(
        'Failed to cancel expired payment intents',
        expect.any(Error),
      );
    });
  });
});
