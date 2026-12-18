import { z } from 'zod';
import { tableSchema, type Table } from './tables.js';

export const wsErrorCodeSchema = z.enum([
  'NOT_FOUND',
  'INVALID',
  'INTERNAL',
  'RATE_LIMITED',
]);

export type WsErrorCode = z.infer<typeof wsErrorCodeSchema>;

export const wsAckFailureSchema = z.object({
  ok: z.literal(false),
  code: wsErrorCodeSchema,
});

export const wsAckSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
  }),
  wsAckFailureSchema,
]);

export type WsAck = z.infer<typeof wsAckSchema>;

export const tableJoinAckSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    snapshot: tableSchema,
  }),
  wsAckFailureSchema,
]);

export type TableJoinAck = z.infer<typeof tableJoinAckSchema>;

export const WS_EVENTS = {
  TABLE_JOIN: 'table:join',
  TABLE_LEAVE: 'table:leave',
  TABLE_STATE: 'table:state',
  TABLE_REMOVED: 'table:removed',
  STAFF_JOIN: 'staff:join',
  STAFF_LEAVE: 'staff:leave',
  STAFF_REVOKED: 'staff:revoked',
  CASINO_DAY_RESET: 'casino:day-reset',
  PING: 'ping',
  PONG: 'pong',
  STATS_CHANGED: 'stats:changed',
  LOBBY_TABLE: 'lobby:table',
  LOBBY_TABLE_REMOVED: 'lobby:table-removed',
} as const;

export type WsEventName = (typeof WS_EVENTS)[keyof typeof WS_EVENTS];

export interface TableJoinPayload {
  tableId: string;
  casinoId: string;
}

export interface TableLeavePayload {
  tableId: string;
}

export interface TableRemovedPayload {
  tableId: string;
}

export interface StaffJoinPayload {
  casinoId: string;
}

export interface StaffLeavePayload {
  casinoId: string;
}

export interface StaffRevokedPayload {
  casinoId: string;
}

export interface StatsChangedPayload {
  casinoId: string;
}

export interface WsClientToServerEvents {
  [WS_EVENTS.TABLE_JOIN]: (
    payload: TableJoinPayload,
    ack: (res: TableJoinAck) => void,
  ) => void;
  [WS_EVENTS.TABLE_LEAVE]: (payload: TableLeavePayload) => void;
  [WS_EVENTS.STAFF_JOIN]: (
    payload: StaffJoinPayload,
    ack: (res: WsAck) => void,
  ) => void;
  [WS_EVENTS.STAFF_LEAVE]: (payload: StaffLeavePayload) => void;
  [WS_EVENTS.PING]: (payload: string) => void;
}

export interface WsServerToClientEvents {
  [WS_EVENTS.PONG]: (payload: { message: string }) => void;
  [WS_EVENTS.TABLE_REMOVED]: (payload: TableRemovedPayload) => void;
  [WS_EVENTS.TABLE_STATE]: (payload: Table) => void;
  [WS_EVENTS.CASINO_DAY_RESET]: () => void;
  [WS_EVENTS.STAFF_REVOKED]: (payload: StaffRevokedPayload) => void;
  [WS_EVENTS.STATS_CHANGED]: (payload: StatsChangedPayload) => void;
  [WS_EVENTS.LOBBY_TABLE_REMOVED]: (payload: TableRemovedPayload) => void;
  [WS_EVENTS.LOBBY_TABLE]: (payload: Table) => void;
}
