import { describe, it, expect } from '@jest/globals';
import { ExecutionContext, InternalServerErrorException } from '@nestjs/common';
import { currentSessionFactory } from '../utils/current-session.decorator';

// @CurrentSession() returns the session AuthGuard kept on the request; missing
// means a @Public() route or a guard that did not run: a server bug, so a 500.
const ctxFor = (req: object) =>
  ({
    switchToHttp: () => ({ getRequest: () => req }),
  }) as unknown as ExecutionContext;

describe('@CurrentSession()', () => {
  it('returns the verified session set by AuthGuard', () => {
    const verifiedSession = {
      id: 'u1',
      role: 'USER',
      exp: 2,
      iat: 1,
      sessionId: 's',
    };
    expect(currentSessionFactory(undefined, ctxFor({ verifiedSession }))).toBe(
      verifiedSession,
    );
  });

  it('throws a 500 when there is none', () => {
    expect(() => currentSessionFactory(undefined, ctxFor({}))).toThrow(
      InternalServerErrorException,
    );
  });
});
