import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UsersService } from '../users/users.service';
import { CasinosAccessService } from '../casinos/casinos-access.service';
import { CasinoRole } from '../generated/prisma/enums';

/**
 * THE rule for a casino's staff room, used by both places that decide it:
 *  - the gateway, on staff:join;
 *  - the listener, on membership.changed (revocation).
 * One rule in one place: if they ever differed, a socket could be let in by one
 * and never removed by the other.
 *
 * Answers from the DATABASE, never from socket.data.user (a snapshot taken at the
 * handshake: an ADMIN demoted since then would keep access). Same rule as the HTTP
 * staff routes: assertAccess at FLOOR level, global ADMINs included. A deleted or
 * missing user is refused.
 *
 * Refusals (404 / 403) are a normal answer: false. Any other error (DB down) is
 * rethrown: a crash must never be mistaken for a refusal (nor for an access).
 */
@Injectable()
export class WsStaffAccessService {
  constructor(
    private readonly users: UsersService,
    private readonly casinoAccess: CasinosAccessService,
  ) {}

  async hasStaffAccess(userId: string, casinoId: string): Promise<boolean> {
    try {
      const user = await this.users.findById(userId);
      if (user.deletedAt) return false;
      await this.casinoAccess.assertAccess(user, casinoId, CasinoRole.FLOOR);
      return true;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof ForbiddenException
      )
        return false;
      throw error;
    }
  }
}
