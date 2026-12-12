import { Role } from '../../generated/prisma/client';

// interface containing the payload of the JWT, sub = user.id, role = role.
export interface JwtPayload {
  sub: string;
  role: Role;
  // Session id: a random UUID added by AuthService.issueToken, one per login. Lets
  // logout end the sockets of THIS session only (other devices keep theirs).
  // Optional in the type because a token issued before it existed has none:
  // SessionService refuses such tokens.
  jti?: string;
  // Added automatically when signing (signOptions.expiresIn in auth.module.ts),
  // in SECONDS since 1970. Optional in the type because a token signed without
  // expiresIn has none: SessionService refuses such tokens.
  exp?: number;
  // Added automatically when signing, in SECONDS since 1970: when this session
  // started. DELETE /users/me uses it to require a recent login. Optional in the
  // type: SessionService refuses tokens without it.
  iat?: number;
}
