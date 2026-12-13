import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { mailConfig } from './mail.config';

// Sends emails through SMTP (Mailpit locally). Errors are NOT caught here:
// the caller (the mail listener) decides that a failed email must not break anything.
@Injectable()
export class MailService {
  private readonly transporter: Transporter;

  constructor(
    @Inject(mailConfig.KEY)
    private readonly mail: ConfigType<typeof mailConfig>,
  ) {
    // Created once, reused for every email. secure: false = no TLS (Mailpit on 1025).
    this.transporter = createTransport({
      host: this.mail.host,
      port: this.mail.port,
      secure: false,
    });
  }

  async send(to: string, subject: string, text: string) {
    return await this.transporter.sendMail({
      from: this.mail.from,
      to,
      subject,
      text,
    });
  }
}
