/**
 * Real-time entry point of the backend (Socket.IO).
 *
 * How a client gets in:
 *  1. The browser opens wss://<host>/socket.io/ (nginx forwards it here, see infra/nginx/default.conf).
 *  2. The handshake middleware (afterInit) checks the Origin and the session cookie
 *     BEFORE the connection exists. Refused = the client gets a `connect_error`.
 *  3. Accepted: handleConnection joins the personal room `user:<id>` and the
 *     `lobby` room, and schedules a disconnection for the moment the JWT expires.
 *     Both are joined by the server at connect, so they come back by themselves
 *     after a reconnect.
 *
 *  4. The client then joins the other rooms explicitly: table:join / staff:join
 *     (and leaves them with table:leave / staff:leave). Those are lost on
 *     reconnect: the front must join them again on every `connect`.
 *
 * Security model: authentication is done ONCE, at the handshake. The HTTP guards
 * (AuthGuard, RolesGuard) let WebSocket messages through on purpose, so every
 * handler that needs a permission (e.g. casino membership) must check it itself
 * and throw a WebSocketsException with a code (and a reason for the log) when refused.
 * Payloads are DTO CLASSES (dto/websockets.dto.ts): the global ValidationPipe
 * checks them, an invalid one never reaches the handler (client gets INVALID).
 *
 * Rules for every handler (see the contract in @transcendence/shared):
 *  - succeed by RETURNING the ack ({ ok: true, ... }); Nest sends it to the client's
 *    callback. Fail by THROWING. Never return { ok: false } yourself: the
 *    WsLoggingExceptionFilter would not see it, so nothing would be logged.
 *  - a handler that returns an object declares its schema with
 *    @SerializeOptions({ schema: wsAckSchema }): the global serializer rejects any
 *    undeclared response (the client would get INTERNAL), and strips undeclared fields.
 *  - never return an object with an `event` field: Nest would emit it as an event
 *    instead of answering the ack.
 *  - leaves return nothing (fire-and-forget, no ack).
 *
 * Errors thrown in a handler are logged ONCE and answered through the client's ack
 * with { ok: false, code } by WsLoggingExceptionFilter. No 'exception' event.
 */
import {
  Logger,
  NotFoundException,
  SerializeOptions,
  UnauthorizedException,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { ConfigService } from '@nestjs/config';
import { SessionService } from '../auth/session.service';
import { parse } from 'cookie';
import { COOKIE_NAME } from '../auth/utils/cookie';
import type { AppServer, AppSocket } from './utils/websockets.types';
import { casinoStaffRoom, lobbyRoom, tableRoom, userRoom } from './utils/rooms';
import { WsLoggingExceptionFilter } from './websockets.logging-exception-filter';
import {
  Table,
  TableJoinAck,
  tableJoinAckSchema,
  tableSchema,
  WS_EVENTS,
  WsAck,
  wsAckSchema,
} from '@transcendence/shared';
import {
  StaffJoinDto,
  StaffLeaveDto,
  TableJoinDto,
  TableLeaveDto,
} from './dto/websockets.dto';
import { WsStaffAccessService } from './websockets.staff-access.service';
import { WebSocketsException } from './utils/websockets.exception';
import { TablesService } from '../tables/tables.service';
import {
  WS_JOIN_THROTTLE,
  WsThrottlerGuard,
} from './utils/websockets.throttler-guard';
import { Throttle } from '@nestjs/throttler';

import { websocketConnections } from '../metrics/metrics';
// No options: default namespace "/" and default path "/socket.io/", which is what
// nginx routes here and what socket.io-client uses by default.
@UseFilters(WsLoggingExceptionFilter)
@WebSocketGateway()
export class WebsocketsGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  // The Socket.IO server, injected by Nest. Use it to emit to rooms:
  // this.server.to(userRoom(id)).emit(...)
  @WebSocketServer() server: AppServer;
  private readonly logger: Logger = new Logger(WebsocketsGateway.name);
  // The only origin allowed to open a socket (exact match: scheme + host + port).
  private readonly frontendUrl: string;

  constructor(
    private readonly config: ConfigService,
    private readonly session: SessionService,
    private readonly tables: TablesService,
    private readonly staffAccess: WsStaffAccessService,
  ) {
    // Read once at startup: a missing FRONTEND_URL crashes the app at boot,
    // not at the first connection. Do not add computed values as constructor
    // parameters: Nest would try to inject them.
    this.frontendUrl = this.config.getOrThrow<string>('FRONTEND_URL');
  }

  // Test handler: answers to the sender only (client.emit), never broadcasts.
  // Not @Public(): it is protected by the handshake like every other handler.
  @SubscribeMessage('ping')
  handleMessage(
    @MessageBody() _message: string,
    @ConnectedSocket() client: AppSocket,
  ): void {
    client.emit('pong', { message: 'pong' });
  }

  // Client IP for the logs ONLY, never for a security decision.
  // nginx overwrites X-Forwarded-For with the real client address; we still take
  // the first entry in case a proxy appends to it (list "client, proxy1") or the
  // header is repeated (array). Without the header (tests, direct access), we fall
  // back to the TCP address. Note: with rootless Docker it is the Docker gateway IP.
  private getClientIp(socket: AppSocket): string {
    const xff = socket.handshake.headers['x-forwarded-for'];

    const rawIp = Array.isArray(xff) ? xff[0] : xff?.split(',')[0];

    const cleaned = rawIp?.trim();
    return cleaned || socket.handshake.address;
  }

  // Logs WHY a handshake was refused (server side only) and returns the error
  // for next(). The client always gets the same generic 'unauthorized', so an
  // attacker cannot learn which check failed. Never log the token itself.
  private reject(
    socket: AppSocket,
    reason: 'bad origin' | 'missing cookie' | 'invalid session',
  ): Error {
    this.logger.warn(
      `WS refused (${reason}) socket=${socket.id} origin=${socket.handshake.headers.origin} ip=${this.getClientIp(socket)}`,
    );
    return new Error('unauthorized');
  }

  // Ends a session whose JWT has expired. disconnect(true) closes the underlying
  // connection, not only this namespace. The client then receives the reason
  // 'io server disconnect', after which socket.io-client does NOT reconnect by
  // itself: the frontend must refresh the session, then call socket.connect().
  // A normal expiry is ordinary information ('log'); a token already expired at
  // connection time is unusual ('warn').
  private expire(
    socket: AppSocket,
    reason: 'already expired' | 'expired',
  ): void {
    const level = reason === 'already expired' ? 'warn' : 'log';
    this.logger[level](
      `Session ${reason} socket=${socket.id} user=${socket.data.user.id}`,
    );
    socket.disconnect(true);
  }

  // Lifecycle hook, called once by Nest when the server is ready.
  // We register the handshake middleware here: it runs for every new socket
  // BEFORE the connection is accepted, so no message can be handled before the
  // user is authenticated (handleConnection would be too late: the socket is
  // already connected and Nest does not wait for an async handleConnection).
  afterInit(_server: AppServer) {
    this.logger.log('init');
    this.server.use(async (socket, next) => {
      // Every refusal must `return next(...)`: calling next() does not stop the
      // function, and a second next() would accept the socket anyway.

      // 1. Origin, first: it is free (string comparison), while the session check
      //    costs a JWT verification + a DB query. The browser sets Origin itself,
      //    so a malicious page cannot fake it (anti cross-site WebSocket hijacking:
      //    CORS does not apply to WebSockets and SameSite=lax ignores the port).
      //    A script can fake it, but a script has no victim's cookie.
      if (socket.handshake.headers.origin !== this.frontendUrl) {
        return next(this.reject(socket, 'bad origin'));
      }
      // 2. Session cookie. There is no cookie-parser on the WebSocket side, so we
      //    parse the raw Cookie header ourselves (undefined when there is none).
      const cookies = parse(socket.handshake.headers.cookie ?? '');
      const token = cookies[COOKIE_NAME];
      if (typeof token !== 'string' || token === '') {
        return next(this.reject(socket, 'missing cookie'));
      }
      // 3. Same verification as HTTP (SessionService): signature, expiry, user
      //    still exists and is not deleted. The result stays on the socket for
      //    its whole life: socket.data.user = { id, role, exp, sessionId }.
      //    role is a snapshot from the handshake: access re-checks read the DB.
      //    sessionId (JWT jti) lets logout end this session's sockets only.
      try {
        socket.data.user = await this.session.verify(token);
        return next();
      } catch (error) {
        // UnauthorizedException = a bad session (expected, warn).
        // Anything else = a real failure (DB down, bug): error + stack, but the
        // client still only gets the generic refusal.
        if (error instanceof UnauthorizedException) {
          return next(this.reject(socket, 'invalid session'));
        } else {
          this.logger.error(
            `WS session verification failed socket=${socket.id} ip=${this.getClientIp(socket)}`,
            error instanceof Error ? error.stack : String(error),
          );
          return next(new Error('unauthorized'));
        }
      }
    });
  }

  // Lifecycle hook, called by Nest for every socket the middleware accepted.
  // Nest does NOT await it: it must never throw or reject.
  async handleConnection(client: AppSocket) {
    websocketConnections.inc();
    this.logger.log(`Client connected: ${client.id}`);
    // Personal room: every tab of the same user joins user:<id>, so
    // this.server.to(userRoom(id)).emit(...) reaches all of them (notifications).
    // Lobby room: every socket also joins it, so the lobby page gets live table
    // changes (lobby:table, lobby:table-removed) without a table:join.
    // join() is synchronous with the default in-memory adapter but async with
    // others (e.g. Redis): we await it, and a failure must not stay silent.
    try {
      await client.join([userRoom(client.data.user.id), lobbyRoom()]);
    } catch (error) {
      // A socket without its personal room or the lobby would silently miss its
      // notifications or the lobby updates: better to fail visibly and let the
      // client reconnect.
      this.logger.error(
        `WS join failed socket=${client.id} user=${client.data.user.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      client.disconnect(true);
      return;
    }
    // The client may have left while we were awaiting join(): handleDisconnect
    // already ran, so a timer created now would never be cleared.
    if (!client.connected) return;
    // exp is in SECONDS (JWT standard), Date.now() in MILLISECONDS.
    const delay = client.data.user.exp * 1000 - Date.now();
    if (delay <= 0) {
      // Rare: the token expired between the middleware check and now.
      this.expire(client, 'already expired');
    } else {
      // Kept on the socket so handleDisconnect can cancel it.
      client.data.expiryTimer = setTimeout(() => {
        this.expire(client, 'expired');
      }, delay);
    }
  }

  // Lifecycle hook, called by Nest whenever a socket goes away, whatever the
  // reason ('transport close', 'client namespace disconnect', 'ping timeout',
  // 'server namespace disconnect' after our own disconnect(true)...).
  handleDisconnect(client: AppSocket, reason?: string) {
    websocketConnections.dec();
    this.logger.log(`Client disconnected: ${client.id}. Reason: ${reason}`);
    // Without this, every closed socket would leave a pending timer behind
    // (memory leak) that later disconnects a dead socket. clearTimeout(undefined)
    // is a no-op, so sockets without a timer are fine.
    clearTimeout(client.data.expiryTimer);
  }

  // Watch a table and get its current state. Open to any authenticated user.
  // Refused (same NOT_FOUND for every case, D6) if the table or its casino is
  // missing or deleted, or if the table is not in the casino named: one
  // TablesService.findById does the access check AND loads the snapshot.
  // - JOIN FIRST, THEN READ: a change committed in between is then either in the
  //   snapshot or sent as table:state. Read-then-join could lose it. The remaining
  //   race (a newer table:state arriving before the ack) is accepted, see docs.
  // - The snapshot is parsed with tableSchema (same contract as table:state); a row
  //   that breaks it is an INTERNAL, never a half-valid snapshot.
  // - ANY failure after the join takes the socket OUT of the room, even if an
  //   earlier join had succeeded: ok:false always means "not in the room".
  @UseGuards(WsThrottlerGuard)
  @Throttle(WS_JOIN_THROTTLE)
  @SerializeOptions({ schema: tableJoinAckSchema })
  @SubscribeMessage(WS_EVENTS.TABLE_JOIN)
  async joinTable(
    @MessageBody() payload: TableJoinDto,
    @ConnectedSocket() socket: AppSocket,
  ): Promise<TableJoinAck> {
    await socket.join(tableRoom(payload.tableId));
    let table: Table;
    let parsed: Table;
    try {
      table = await this.tables.findById(payload.casinoId, payload.tableId);
      parsed = tableSchema.parse(table);
    } catch (error) {
      await socket.leave(tableRoom(payload.tableId));
      if (error instanceof NotFoundException)
        throw new WebSocketsException(
          'NOT_FOUND',
          `Table ${payload.tableId} in casino ${payload.casinoId} could not be found.`,
        );
      throw error;
    }
    return { ok: true, snapshot: parsed };
  }

  // Stop watching a table. No DB check and no ack: leaving is always allowed, and
  // leaving a room you are not in is a no-op. The DTO still matters: without it a
  // malformed payload (null...) would be a TypeError, logged as an error.
  @SubscribeMessage(WS_EVENTS.TABLE_LEAVE)
  async leaveTable(
    @MessageBody() payload: TableLeaveDto,
    @ConnectedSocket() socket: AppSocket,
  ): Promise<void> {
    await socket.leave(tableRoom(payload.tableId));
  }

  // Join a casino's PRIVATE staff room (every table of the casino).
  // - Access: WsStaffAccessService.hasStaffAccess, THE rule shared with the listener
  //   (revocation): user re-read from the DB (role, deletedAt), then assertAccess at
  //   FLOOR level, global ADMINs included (D4). Never socket.data.user (a snapshot
  //   from the handshake). Do not copy that rule here.
  // - JOIN FIRST, THEN CHECK (PR review): with check-then-join, a member removed
  //   between the two was missed by the listener (socket not in the room yet) and
  //   stayed in the staff room for good. Now a removal is either seen by the check,
  //   or finds the socket already in the room and the listener revokes it.
  // - ANY failure after the join (refused, DB down) takes the socket OUT of the
  //   room, even if an earlier join had succeeded: ok:false always means "not in
  //   the room" (same rule as table:join).
  // - Every refusal is the same NOT_FOUND (D6: the client must not learn whether
  //   the casino exists, or why). The reason, for the log only, is generic on
  //   purpose: assertAccess throws the same 404 for "no casino" and "not a member".
  //   Do not add messages to assertAccess: the HTTP filter would send them out.
  @UseGuards(WsThrottlerGuard)
  @Throttle(WS_JOIN_THROTTLE)
  @SerializeOptions({ schema: wsAckSchema })
  @SubscribeMessage(WS_EVENTS.STAFF_JOIN)
  async staffJoin(
    @MessageBody() payload: StaffJoinDto,
    @ConnectedSocket() socket: AppSocket,
  ): Promise<WsAck> {
    const room = casinoStaffRoom(payload.casinoId);
    await socket.join(room);
    let allowed: boolean;
    try {
      allowed = await this.staffAccess.hasStaffAccess(
        socket.data.user.id,
        payload.casinoId,
      );
    } catch (error) {
      // DB down...: out of the room, then rethrown untouched (filter -> INTERNAL).
      await socket.leave(room);
      throw error;
    }
    if (!allowed) {
      await socket.leave(room);
      throw new WebSocketsException(
        'NOT_FOUND',
        `No staff access for user:${socket.data.user.id} to casino:${payload.casinoId} (casino missing or deleted, not a member, or user deleted)`,
      );
    }
    return { ok: true };
  }

  // Leave the staff room. Same as table:leave: no check, no ack.
  @SubscribeMessage(WS_EVENTS.STAFF_LEAVE)
  async staffLeave(
    @MessageBody() payload: StaffLeaveDto,
    @ConnectedSocket() socket: AppSocket,
  ): Promise<void> {
    await socket.leave(casinoStaffRoom(payload.casinoId));
  }
}
