import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { MailService } from '../mail.service';

/*
 * Écrit à partir du ticket, pas du code : MailService envoie un email texte
 * via SMTP, avec l'expéditeur MAIL_FROM de la config. Il ne rattrape pas les
 * erreurs : c'est l'appelant (le listener) qui décide qu'un échec ne casse rien.
 * Aucun vrai serveur SMTP : on remplace sendMail du transport.
 */
describe('MailService', () => {
  const FROM = 'Transcendence <no-reply@transcendence.local>';
  let service: MailService;
  let sendMail: jest.Mock<(opts: Record<string, unknown>) => Promise<unknown>>;

  beforeEach(() => {
    service = new MailService({ host: 'mailpit', port: 1025, from: FROM });
    sendMail = jest.fn<(opts: Record<string, unknown>) => Promise<unknown>>();
    sendMail.mockResolvedValue({ messageId: 'm-1' });
    (service as unknown as { transporter: { sendMail: unknown } }).transporter =
      { sendMail };
  });

  it("envoie avec l'expéditeur de la config, au destinataire, en texte", async () => {
    await service.send('alice@example.test', 'Sujet', 'Corps');

    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({
      from: FROM,
      to: 'alice@example.test',
      subject: 'Sujet',
      text: 'Corps',
    });
  });

  it("n'envoie pas de HTML ni de pièce jointe (un email ne transporte pas de données)", async () => {
    await service.send('alice@example.test', 'Sujet', 'Corps');
    const opts = sendMail.mock.calls[0][0];
    expect(opts).not.toHaveProperty('attachments');
    expect(opts).not.toHaveProperty('html');
  });

  it("laisse remonter l'erreur SMTP (le listener la rattrape)", async () => {
    sendMail.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(service.send('a@example.test', 's', 't')).rejects.toThrow(
      'ECONNREFUSED',
    );
  });
});
