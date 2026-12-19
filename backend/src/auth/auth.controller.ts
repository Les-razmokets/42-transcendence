import {
  Controller,
  Post,
  Body,
  SerializeOptions,
  HttpCode,
  HttpStatus,
  Get,
  Req,
  Res,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { MeResponse, MeResponseInput, meResponseSchema, myProfileUserSchema } from '@transcendence/shared';
import { UsersCreationDto } from '../users/dto/users.dto';
import { Public } from './utils/public.decorator';
import { LoginDto } from './dto/login.dto';
import {
  COOKIE_NAME,
  OAUTH_COOKIE,
  OAUTH_PENDING_COOKIE,
  buildOauthCookieOptions,
  cookieOptions,
  isProd,
} from './utils/cookie';
import type { Response, Request } from 'express';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { FortyTwoClientService } from './oauth/forty-two/forty-two.service';
import * as crypto from 'crypto';
import { FortyTwoAuthException } from './oauth/forty-two/utils/forty-two-auth.exception';
import { User } from '../generated/prisma/client';
import { FortyTwoCompleteDto } from './oauth/forty-two/dto/forty-two-complete.dto';
import { AUTH_ROUTE } from '../common/routes';
import { SessionService } from './session.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DOMAIN_EVENTS, SessionEndedEvent } from '../common/domain-events';
import { VerifiedSession } from './utils/verified.session';
import { UsersService } from '../users/users.service';

@Controller(AUTH_ROUTE)
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService,
    private readonly fortyTwoClient: FortyTwoClientService,
    private readonly session: SessionService,
    private readonly events: EventEmitter2,
    private readonly users: UsersService,
  ) {}

  // Register endpoint with custom response schema.
  @Public()
  @SerializeOptions({ schema: myProfileUserSchema })
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @Post('register')
  register(@Body() dto: UsersCreationDto) {
    return this.auth.register(dto);
  }

  // Login endpoint with custom response schema.
  @Public()
  @SerializeOptions({ schema: myProfileUserSchema })
  @HttpCode(HttpStatus.OK)
  // Rate limiting decorator: allows a maximum of 5 requests per 60 seconds (60000ms) to prevent brute-force attacks
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    // passthrough: true allows NestJS to handle standard returns while still granting raw Response access for cookies
    @Res({ passthrough: true }) res: Response,
  ) {
    const user = await this.auth.login(dto);
    // Generates a JWT containing user ID and role.
    const token = await this.auth.issueToken({ sub: user.id, role: user.role });
    // Set the authentication token securely inside an HTTP-only cookie
    res.cookie(COOKIE_NAME, token, cookieOptions(this.config));
    return user;
  }

  // Logout endpoint. Public (no guard, no req.user) and always 204: it must work
  // even with an expired or broken cookie. Issue 7: if the cookie is a valid
  // session, emit session.ended so the WebSocket side disconnects the sockets of
  // THIS session (its jti) only; the user's other devices stay logged in.
  // verify(), never jwt.decode(): an unsigned token must not end anyone's session.
  // The JWT itself is not revoked (stateless): a copy stays valid until it expires.
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('logout')
  async logout(@Res({ passthrough: true }) res: Response, @Req() req: Request) {
    const token = req.cookies?.[COOKIE_NAME];
    let userSession: VerifiedSession | undefined;
    if (token) {
      try {
        userSession = await this.session.verify(token);
      } catch {
        // Ignore expired/invalid/missing session errors during logout
      }
    }
    if (userSession) {
      this.events.emit(DOMAIN_EVENTS.SESSION_ENDED, {
        userId: userSession.id,
        sessionId: userSession.sessionId,
      } satisfies SessionEndedEvent);
    }
    // Destructure out maxAge to retain matching cookie options (path, domain, secure flags) required to successfully clear it
    const { maxAge: _maxAge, ...clearOptions } = cookieOptions(this.config); // same name/path/sameSite/secure, no maxAge
    // Clear the authentication cookie from the client browser
    res.clearCookie(COOKIE_NAME, clearOptions);
  }

  @Public()
  @SerializeOptions({ schema: meResponseSchema })
  @Get('session')
  async checkSession(
    @Req() req: Request,
  ): Promise<MeResponseInput> {
    const token = req.cookies?.[COOKIE_NAME];
    if (!token)
      return { user: null };
    try {
      const session = await this.session.verify(token);
      const user = await this.users.me(session.id);
      return { user: user };
    } catch (error) {
      if (error instanceof UnauthorizedException)
        return { user: null };
      throw error;
    }
  }

  // 42 OAuth, step 1: sends the browser to the 42 authorization page.
  // The random state is kept in a short-lived cookie and checked again in the callback (CSRF protection).
  // @Res() without passthrough: we answer with res.redirect() ourselves, so nothing goes through
  // the serializer interceptor (which would reject a route without a response schema).
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Get('42')
  redirectTo42(@Res() res: Response) {
    const state = crypto.randomBytes(32).toString('hex');
    res.cookie(
      OAUTH_COOKIE,
      state,
      buildOauthCookieOptions(600, isProd(this.config)),
    );
    res.redirect(this.fortyTwoClient.buildAuthUrl(state));
  }

  // 42 OAuth, step 2: 42 sends the browser back here with ?code=…&state=….
  // The browser is navigating, not calling fetch: this route always redirects to the front end
  // and never answers with JSON. Every failure gives the same generic redirect, on purpose.
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Get('42/callback')
  async callback42(@Res() res: Response, @Req() req: Request) {
    const cookieState = req.cookies[OAUTH_COOKIE];
    const frontUrl = this.config.getOrThrow('FRONTEND_URL');
    // The state is single-use: clear it first, whatever happens next (same path as when it was set).
    const { maxAge: _maxAge, ...clearOauth } = buildOauthCookieOptions(
      0,
      isProd(this.config),
    );
    res.clearCookie(OAUTH_COOKIE, clearOauth);
    // Raw values from req.query: @Query() would let the global ValidationPipe turn an array into "a,b".
    const { code, state } = req.query;

    try {
      if (
        typeof code !== 'string' ||
        typeof state !== 'string' ||
        typeof cookieState !== 'string'
      )
        throw new FortyTwoAuthException();

      // Constant-time comparison; timingSafeEqual throws on different lengths, hence the length check.
      const a = Buffer.from(state);
      const b = Buffer.from(cookieState);
      const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!ok) throw new FortyTwoAuthException();
      const result = await this.auth.handleFortyTwoCallback(code);
      // Known account: normal session cookie, then the home page.
      if (result.kind === 'login') {
        res.cookie(COOKIE_NAME, result.token, cookieOptions(this.config));
        return res.redirect(frontUrl);
      }
      // New account: nothing is written yet. The signed pending token waits for the birth date.
      res.cookie(
        OAUTH_PENDING_COOKIE,
        result.token,
        buildOauthCookieOptions(600, isProd(this.config)),
      );
      return res.redirect(`${frontUrl}/signup/42`);
    } catch (error) {
      if (!(error instanceof FortyTwoAuthException))
        this.logger.error(
          '42 OAuth callback failed',
          error instanceof Error ? error.stack : String(error),
        );
      return res.redirect(`${frontUrl}/login?error=oauth`);
    }
  }

  // 42 OAuth, step 3 (new accounts only): the completion page sends the birth date with fetch.
  // The identity comes from the pending cookie, never from the body. Answers with JSON
  // (201 + profile, or 400 / 401 / 409) and logs the new user in.
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @SerializeOptions({ schema: myProfileUserSchema })
  @Post('42/complete')
  async complete42signup(
    @Res({ passthrough: true }) res: Response,
    @Req() req: Request,
    @Body() dto: FortyTwoCompleteDto,
  ): Promise<User> {
    const pendingToken = req.cookies[OAUTH_PENDING_COOKIE];
    if (typeof pendingToken !== 'string') throw new FortyTwoAuthException();
    const { user, token } = await this.auth.completeFortyTwoSignup(
      pendingToken,
      dto,
    );
    // The pending token is used up: clear it (same path as when it was set) and open a normal session.
    const { maxAge: _maxAge, ...clearOauth } = buildOauthCookieOptions(
      0,
      isProd(this.config),
    );
    res.clearCookie(OAUTH_PENDING_COOKIE, clearOauth);
    res.cookie(COOKIE_NAME, token, cookieOptions(this.config));
    return user;
  }
}
