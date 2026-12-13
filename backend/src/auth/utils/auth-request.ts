import type { Request } from 'express';
import type { Role } from '../../generated/prisma/client';
import type { VerifiedSession } from './verified.session';

// interface that contains the necessary info about an authenticated user.
export interface AuthenticatedUser {
  id: string;
  role: Role;
}

// interface that extends the request interface with the authenticated user.
export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  // The whole verified session (exp, sessionId, iat), set by AuthGuard next to
  // req.user. Read it with @CurrentSession() only on routes that need it.
  verifiedSession?: VerifiedSession;
}
