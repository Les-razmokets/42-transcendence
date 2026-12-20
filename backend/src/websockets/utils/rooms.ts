/**
 * Socket.IO room names, built in ONE place.
 *
 * A room is a server-side group of sockets: `server.to(room).emit(...)` reaches every
 * socket in it. Always build names with these helpers, never by hand: a typo in a
 * room name does not fail, the message simply reaches nobody.
 *
 * Each kind of room has its own prefix ("user:", "table:", "casino:...:staff"), so:
 *  - ids from different DB tables can never collide, even with hand-written UUIDs
 *    in the seed;
 *  - a handler that builds a name from a client value (table:leave, staff:leave)
 *    can only ever reach a room of ITS kind: whatever the client sends, tableRoom()
 *    starts with "table:", so it can never be "user:<id>" or a staff room.
 */

// Personal room of a user: every connected tab of that user joins it
// (see WebsocketsGateway.handleConnection). Used for notifications and to reach
// all sockets of one user. Keyed by the user id: immutable and not personal data,
// unlike the pseudo (can change) or the email.
export function userRoom(id: string): string {
  return `user:${id}`;
}

// Public room of a poker table: anyone authenticated may watch it (table:join checks
// that the table and its casino exist). It gets the full table state (status, blinds,
// seats, money on the table): every viewer may read it, only staff may change it,
// and that is enforced by the HTTP routes, not here.
export function tableRoom(id: string): string {
  return `table:${id}`;
}

// PRIVATE room of a casino's staff: FLOOR/OWNER members of that casino and global
// ADMINs (staff:join checks it with CasinosAccessService). It gets the state of EVERY
// table of the casino, so a staff page follows the whole casino with one join instead
// of joining each table room.
export function casinoStaffRoom(id: string): string {
  return `casino:${id}:staff`;
}

// Inverse of casinoStaffRoom: the casino id of a staff room, or null for any other
// room (user, table, the socket's own id). Keep it in sync with casinoStaffRoom.
export function casinoIdOfStaffRoom(room: string): string | null {
  return /^casino:(.+):staff$/.exec(room)?.[1] ?? null;
}

// Public room of the lobby: EVERY authenticated socket joins it at connect
// (see WebsocketsGateway.handleConnection), with no table:join, so no join
// throttle. It gets `lobby:table` (the full table, whatever its status: the
// front shows only OPEN ones) on every table change, and `lobby:table-removed`
// when a table is deleted. Same data as the table rooms and GET /tables, so
// nothing new is exposed. Never send it `table:state`: the table and staff
// pages listen for that one. No id, so not matched by casinoIdOfStaffRoom.
export function lobbyRoom(): string {
  return 'lobby';
}
