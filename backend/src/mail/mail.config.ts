import { registerAs } from '@nestjs/config';

// SMTP settings, read from .env and injected with @Inject(mailConfig.KEY).
// Throws at boot if a variable is missing: a forgotten setting is a setup mistake,
// caught at startup. A mail server that is down is handled at send time instead.
export const mailConfig = registerAs('mail', () => {
  const host = process.env.SMTP_HOST;
  const port: number = Number(process.env.SMTP_PORT);
  const from = process.env.MAIL_FROM;

  if (!host || !from || !Number.isInteger(port) || port <= 0)
    throw new Error('Missing mail variables from .env.');

  return {
    host,
    port,
    from,
  };
});
