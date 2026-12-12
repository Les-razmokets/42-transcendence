import type { AuthenticatedRequest } from './auth-request';
import type { VerifiedSession } from './verified.session';
import {
  createParamDecorator,
  ExecutionContext,
  InternalServerErrorException,
} from '@nestjs/common';

export const currentSessionFactory = (
  _data: unknown,
  ctx: ExecutionContext,
): VerifiedSession => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  // Set by AuthGuard: missing means the route is @Public() or the guard did not run.
  if (!req.verifiedSession) throw new InternalServerErrorException();
  return req.verifiedSession;
};

// Like @CurrentUser(), but the whole verified session (exp, sessionId, iat).
// For the few routes that need more than { id, role }, e.g. a "fresh login" check.
export const CurrentSession = createParamDecorator(currentSessionFactory);
