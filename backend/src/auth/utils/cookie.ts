import type { CookieOptions } from 'express';
import { OAUTH_42_PATH } from '../../common/routes';
import { ConfigService } from '@nestjs/config';
import { getJwtLifetimeSeconds } from './jwt.lifetime';

export const COOKIE_NAME = 'access_token';
export const OAUTH_COOKIE = 'oauth_token';
export const OAUTH_PENDING_COOKIE = 'pending_token';

// Build the cookie options.
export function cookieOptions(config: ConfigService) {
  return buildCookieOptions(
    getJwtLifetimeSeconds(config),
    isProd(config),
  );
}

// True in production: cookies get the Secure flag there (HTTPS only).
export function isProd(config: ConfigService): boolean {
  return config.get('NODE_ENV') === 'production';
}

// helper function to build cookies with the right options
export function buildCookieOptions(
  lifetimeSeconds: number,
  secure: boolean,
): CookieOptions {
  return {
    httpOnly: true, // Prevents client-side JavaScript from accessing the cookie (protects against XSS attacks)
    sameSite: 'lax', // Restricts cookie sharing on cross-site requests (moderate protection against CSRF attacks)
    secure: secure, // Ensures the cookie is only transmitted over HTTPS (true in production)
    path: '/', // Specifies the URL path for which the cookie is valid (here, the entire site)
    maxAge: lifetimeSeconds * 1000, // Cookie lifetime in milliseconds
  };
}

// same flags as the session cookie, but scoped to the 42 routes only:
// the browser sends the state and pending cookies nowhere else
export function buildOauthCookieOptions(
  lifetimeSeconds: number,
  secure: boolean,
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: secure,
    path: OAUTH_42_PATH,
    maxAge: lifetimeSeconds * 1000,
  };
}
