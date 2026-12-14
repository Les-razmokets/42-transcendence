// Loaded by Jest after the test framework, before every e2e test file (see "setupFilesAfterEnv"
// in jest-e2e.json). Suites that boot AppModule would otherwise send real emails through
// nodemailer to the fake SMTP_HOST of setup-env.ts, and log a failure for each one.
// Stubbed on the prototype: no app instance exists here, and every MailService shares it.
// Re-applied before each test because some suites call jest.restoreAllMocks(), which also
// restores this spy. users.me.emails.e2e-spec.ts spies on the instance, which takes precedence.
import { beforeEach, jest } from '@jest/globals';
import { MailService } from '../src/mail/mail.service';

beforeEach(() => {
  jest.spyOn(MailService.prototype, 'send').mockResolvedValue({} as never);
});
