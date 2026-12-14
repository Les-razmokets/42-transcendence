import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mailConfig } from '../mail.config';

/*
 * Écrit à partir du ticket, pas du code : SMTP_HOST, SMTP_PORT et MAIL_FROM
 * sont lus au démarrage ; une variable oubliée ou un port invalide bloque le
 * démarrage (erreur de configuration), plutôt que de casser au premier envoi.
 * registerAs() renvoie la factory : on l'appelle avec un process.env contrôlé.
 */

const KEYS = ['SMTP_HOST', 'SMTP_PORT', 'MAIL_FROM'] as const;

describe('mailConfig', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    process.env.SMTP_HOST = 'mailpit';
    process.env.SMTP_PORT = '1025';
    process.env.MAIL_FROM = 'Transcendence <no-reply@transcendence.local>';
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('lit les trois variables, le port en nombre', () => {
    expect(mailConfig()).toEqual({
      host: 'mailpit',
      port: 1025,
      from: 'Transcendence <no-reply@transcendence.local>',
    });
  });

  it.each(KEYS)('refuse de démarrer si %s manque', (key) => {
    delete process.env[key];
    expect(() => mailConfig()).toThrow();
  });

  it.each(KEYS)('refuse de démarrer si %s est vide', (key) => {
    process.env[key] = '';
    expect(() => mailConfig()).toThrow();
  });

  it.each(['abc', '0', '-25', '10.5'])(
    'refuse un SMTP_PORT invalide (%s)',
    (port) => {
      process.env.SMTP_PORT = port;
      expect(() => mailConfig()).toThrow();
    },
  );
});
