import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, ThrottlerLimitDetail } from '@nestjs/throttler';
import { AppSocket } from './websockets.types';
import { WebSocketsException } from './websockets.exception';

// Limit for table:join and staff:join (each reads the DB): 20 per 10 s, per user
// and per event. A real user never reaches it; a client in a loop is cut at once.
// One constant so both joins always share the same limit.
export const WS_JOIN_THROTTLE = { default: { limit: 20, ttl: 10_000 } };

/**
 * Rate limit for WebSocket handlers. Put it on a handler with
 * @UseGuards(WsThrottlerGuard) + @Throttle(WS_JOIN_THROTTLE); only the joins have it
 * (leaves and ping cost nothing and are never limited).
 *
 * Extends ThrottlerGuard, NOT AppThrottlerGuard: the global AppThrottlerGuard skips
 * every non-HTTP context on purpose (otherwise every WS handler would get the
 * 100 / 10 min HTTP default), so extending it would limit nothing.
 *
 * ThrottlerGuard does the counting (limits from @Throttle, one key per handler,
 * in-memory storage, THROTTLE_DISABLED through skipIf). It is written for HTTP;
 * the overrides below adapt it to a socket:
 *  - the "request" is the socket, there is no response (no headers to set);
 *  - counted per USER, not per IP or socket: tabs and reconnections share it;
 *  - over the limit: WebSocketsException('RATE_LIMITED'), which the filter turns
 *    into the ack { ok: false, code: 'RATE_LIMITED' } (no disconnection).
 * Guards run before pipes: invalid payloads count too, on purpose.
 */
@Injectable()
export class WsThrottlerGuard extends ThrottlerGuard {
  // The socket plays the request; no response object exists on a socket.
  protected override getRequestResponse(context: ExecutionContext): {
    req: Record<string, any>;
    res: Record<string, any>;
  } {
    const socket = context.switchToWs().getClient<AppSocket>();
    return { req: socket, res: {} };
  }

  // X-RateLimit-* / Retry-After are HTTP headers: nothing to set on a socket.
  protected override setResponseHeader(
    _res: Record<string, any>,
    _name: string,
    _value: string | number,
  ): void {
    return;
  }

  // Per user (T3). Every accepted socket has data.user (set at the handshake): a
  // socket without it is a bug, so fail loudly (-> INTERNAL) rather than fall back
  // to a per-socket or shared counter that would break the limit.
  protected override async getTracker(
    req: Record<string, any>,
  ): Promise<string> {
    const userId = req.data?.user?.id;
    if (!userId) {
      throw new Error(
        'WsThrottlerGuard: socket without data.user (handshake bug)',
      );
    }
    return String(userId);
  }

  // Over the limit: RATE_LIMITED in the ack. The reason only goes to the log
  // (the filter never sends it to the client).
  protected override throwThrottlingException(
    context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const event = context.switchToWs().getPattern();
    const { tracker, limit, ttl, totalHits } = throttlerLimitDetail;
    const reason = `Rate limited: user=${tracker} event=${event} (${totalHits} > ${limit} per ${ttl / 1000}s)`;
    throw new WebSocketsException('RATE_LIMITED', reason);
  }
}
