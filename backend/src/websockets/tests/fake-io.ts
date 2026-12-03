/*
 * An in-memory stand-in for the Socket.IO server, with REAL room semantics, so
 * tests check what each socket receives and which rooms it is in, not which
 * Socket.IO methods were called.
 *
 * Supported like Socket.IO: `to` / `in` (string or array, chainable, union of
 * rooms, a socket in several targeted rooms gets the message ONCE), `except`,
 * `emit` with no room (= every socket), `socketsJoin` / `socketsLeave` /
 * `disconnectSockets` / `fetchSockets` on the server or on a room selection.
 * Delivery is immediate: a socket gets a message only if it is targeted AT THE
 * MOMENT of the emit.
 */

export type Received = { event: string; args: unknown[] };

export class FakeClient {
  readonly rooms = new Set<string>();
  readonly inbox: Received[] = [];
  connected = true;
  constructor(readonly id: string) {}

  got(event: string): unknown[][] {
    return this.inbox.filter((m) => m.event === event).map((m) => m.args);
  }
}

type Rooms = string | string[];
const list = (r: Rooms) => (Array.isArray(r) ? r : [r]);

class Selection {
  constructor(
    private readonly io: FakeIo,
    private readonly include: string[],
    private readonly exclude: string[],
  ) {}

  to(r: Rooms) {
    return new Selection(this.io, [...this.include, ...list(r)], this.exclude);
  }
  in(r: Rooms) {
    return this.to(r);
  }
  except(r: Rooms) {
    return new Selection(this.io, this.include, [...this.exclude, ...list(r)]);
  }

  targets(): FakeClient[] {
    return this.io.clients.filter(
      (c) =>
        c.connected &&
        (this.include.length === 0 ||
          this.include.some((r) => c.rooms.has(r))) &&
        !this.exclude.some((r) => c.rooms.has(r)),
    );
  }

  emit(event: string, ...args: unknown[]) {
    this.io.failIfBroken();
    for (const c of this.targets()) c.inbox.push({ event, args });
    return true;
  }
  socketsJoin(r: Rooms) {
    this.io.failIfBroken();
    for (const c of this.targets())
      for (const room of list(r)) c.rooms.add(room);
  }
  socketsLeave(r: Rooms) {
    this.io.failIfBroken();
    for (const c of this.targets())
      for (const room of list(r)) c.rooms.delete(room);
  }
  disconnectSockets() {
    for (const c of this.targets()) c.connected = false;
  }
  fetchSockets() {
    return Promise.resolve(this.targets().map((c) => ({ id: c.id })));
  }
}

export class FakeIo {
  readonly clients: FakeClient[] = [];
  private broken: Error | null = null;

  /** A connected socket already in `rooms`. */
  connect(id: string, ...rooms: string[]) {
    const c = new FakeClient(id);
    rooms.forEach((r) => c.rooms.add(r));
    this.clients.push(c);
    return c;
  }

  /** Every later emit / join / leave throws (adapter down). */
  breakWith(err: Error) {
    this.broken = err;
  }
  failIfBroken() {
    if (this.broken) throw this.broken;
  }

  private all() {
    return new Selection(this, [], []);
  }
  to(r: Rooms) {
    return this.all().to(r);
  }
  in(r: Rooms) {
    return this.all().in(r);
  }
  except(r: Rooms) {
    return this.all().except(r);
  }
  emit(event: string, ...args: unknown[]) {
    return this.all().emit(event, ...args);
  }
  socketsJoin(r: Rooms) {
    this.all().socketsJoin(r);
  }
  socketsLeave(r: Rooms) {
    this.all().socketsLeave(r);
  }
  disconnectSockets() {
    this.all().disconnectSockets();
  }
  fetchSockets() {
    return this.all().fetchSockets();
  }
  // Socket.IO exposes the default namespace's sockets too; kept minimal.
  get sockets() {
    return this;
  }
}

/** Every message any socket received, for "nothing was sent" checks. */
export const allReceived = (io: FakeIo) => io.clients.flatMap((c) => c.inbox);
