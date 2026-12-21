import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import {
  DOMAIN_EVENTS,
  type UserUpdatedByAdminEvent,
  type UserDeletedEvent,
  type UserExportedEvent,
  type UserUpdatedEvent,
} from '../common/domain-events';
import { MailService } from './mail.service';
import {
  adminUpdatedEmail,
  deletedEmail,
  exportedEmail,
  updatedEmail,
} from './utils/mail.templates';
import type { EmailContent } from './utils/mail.struct';

// A caught error is `unknown` (JS can throw anything): narrow it before reading `.code`.
// Nodemailer errors carry a code (ECONNECTION, EENVELOPE...). We log only that code:
// the full error message can contain the recipient's address, and logs must not hold personal data.
const errorCode = (error: unknown): string =>
  error instanceof Error && 'code' in error ? String(error.code) : 'unknown';

// Sends the GDPR confirmation emails, after the commit (the events are emitted then).
// emit() does not wait for this listener: a slow or stopped mail server never delays
// nor breaks the HTTP response. A failure is only logged.
@Injectable()
export class MailListener {
  private readonly logger = new Logger(MailListener.name);

  constructor(private readonly mail: MailService) {}

  @OnEvent(DOMAIN_EVENTS.USER_DELETED)
  async onUserDeleted(event: UserDeletedEvent): Promise<void> {
    // event.email = the address read BEFORE anonymization
    await this.trySend(
      event.userId,
      event.email,
      deletedEmail(event.at, event.language),
      'deletion',
    );
  }

  @OnEvent(DOMAIN_EVENTS.USER_UPDATED)
  async onUserUpdated(event: UserUpdatedEvent): Promise<void> {
    await this.trySend(
      event.userId,
      event.email,
      updatedEmail(event.fields, event.at, event.language),
      'update',
    );
  }

  @OnEvent(DOMAIN_EVENTS.USER_EXPORTED)
  async onUserExported(event: UserExportedEvent): Promise<void> {
    await this.trySend(
      event.userId,
      event.email,
      exportedEmail(event.at, event.language),
      'export',
    );
  }

  @OnEvent(DOMAIN_EVENTS.USER_UPDATED_BY_ADMIN)
  async onUserUpdatedByAdmin(event: UserUpdatedByAdminEvent): Promise<void> {
    await this.trySend(
      event.userId,
      event.email,
      adminUpdatedEmail(event.fields, event.at),
      'admin update',
    );
  }

  // One try/catch for the three emails: never throws, logs the userId and the error code only.
  private async trySend(
    userId: string,
    to: string,
    content: EmailContent,
    kind: string,
  ): Promise<void> {
    try {
      await this.mail.send(to, content.subject, content.text);
    } catch (error) {
      this.logger.error(
        `Sending the ${kind} confirmation email to user=${userId} failed (code=${errorCode(error)}).`,
      );
    }
  }
}
