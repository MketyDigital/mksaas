import { buildProviderMessage } from '../../../../workers/mail-dispatch/src/index';

describe('Cloudflare Mail dispatch payload', () => {
  const baseJob = {
    kind: 'inbox' as const,
    tenantId: 'tenant-1',
    messageId: 'message-1',
    mailboxId: 'mailbox-1',
    from: { email: 'info@mkety.com' },
    to: { email: 'fxhighpriest01@gmail.com' },
    subject: 'Delivery test',
    text: 'Checking Cloudflare Email Service delivery.',
  };

  it('uses plain address strings when display names are absent', () => {
    const payload = buildProviderMessage({
      ...baseJob,
      cc: [{ email: 'cc@example.com' }],
      bcc: [{ email: 'bcc@example.com' }],
      replyTo: { email: 'support@mkety.com' },
    });

    expect(payload).toMatchObject({
      from: 'info@mkety.com',
      to: 'fxhighpriest01@gmail.com',
      cc: ['cc@example.com'],
      bcc: ['bcc@example.com'],
      replyTo: 'support@mkety.com',
    });
  });

  it('keeps Cloudflare named address objects only when the name is present', () => {
    const payload = buildProviderMessage({
      ...baseJob,
      from: { email: 'info@mkety.com', name: 'Mkety Mail' },
      to: { email: 'fxhighpriest01@gmail.com', name: 'Fx High Priest' },
      replyTo: { email: 'support@mkety.com', name: 'Mkety Support' },
    });

    expect(payload).toMatchObject({
      from: { email: 'info@mkety.com', name: 'Mkety Mail' },
      to: { email: 'fxhighpriest01@gmail.com', name: 'Fx High Priest' },
      replyTo: { email: 'support@mkety.com', name: 'Mkety Support' },
    });
  });
});
