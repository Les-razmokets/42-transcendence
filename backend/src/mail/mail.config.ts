import { registerAs } from "@nestjs/config";

export const mailConfig = registerAs('mail', () => {
  const host = process.env.SMTP_HOST;
  const port: number = Number(process.env.SMTP_PORT);
  const from = process.env.MAIL_FROM;

  if (
    !host ||
    !from ||
    !Number.isInteger(port) ||
    port <= 0
  )
    throw new Error('Missing mail variables from .env.');
  
  return {
    host,
    port,
    from,
  }
});