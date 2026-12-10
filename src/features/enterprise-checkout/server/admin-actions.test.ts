jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));

jest.mock('@/features/platform-content/server/authorization', () => ({
  requirePlatformControlAccess: jest.fn(),
}));

jest.mock('@/features/enterprise-checkout/server/service', () => ({
  enterpriseCheckoutService: {
    createEnterpriseCheckout: jest.fn(),
  },
}));

jest.mock('@/shared/db/server-action', () => ({
  withServerActionDatabase: (work: () => Promise<unknown>) => work(),
}));

jest.mock('@/features/mail/server/platform-sender', () => ({
  sendPlatformMail: jest.fn(),
}));

import { enterpriseCheckoutService } from '@/features/enterprise-checkout/server/service';
import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { sendPlatformMail } from '@/features/mail/server/platform-sender';

import { createEnterprisePaymentLink } from './admin-actions';

const mockedRequireAccess = requirePlatformControlAccess as jest.MockedFunction<typeof requirePlatformControlAccess>;
const mockedCreateCheckout = enterpriseCheckoutService.createEnterpriseCheckout as jest.MockedFunction<
  typeof enterpriseCheckoutService.createEnterpriseCheckout
>;
const mockedSendPlatformMail = sendPlatformMail as jest.MockedFunction<typeof sendPlatformMail>;

describe('admin-issued Enterprise payment links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('requires Platform Control access and creates the exact negotiated installment through the selected provider', async () => {
    mockedRequireAccess.mockResolvedValue({ userId: 'admin-1', email: 'admin@mkety.com' } as never);
    mockedCreateCheckout.mockResolvedValue({
      orderId: 'MKETY-ENT-1',
      provider: 'nowpayments',
      redirectUrl: 'https://invoice.example/enterprise-1',
      status: 'checkout_created',
    });
    mockedSendPlatformMail.mockResolvedValue({ ok: true } as never);

    const result = await createEnterprisePaymentLink('mkety', {
      fullName: 'Enterprise Customer',
      companyName: 'Customer Ltd',
      email: 'buyer@example.com',
      scopeId: 'trading',
      projectName: 'Trading Infrastructure',
      projectDescription: 'Agreed implementation scope.',
      amount: '2500.00',
      provider: 'nowpayments',
      installmentLabel: '50% deposit',
    });

    expect(mockedRequireAccess).toHaveBeenCalledWith('mkety');
    expect(mockedCreateCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        amount: '2500.00',
        currency: 'USD',
        provider: 'nowpayments',
        scopeId: 'trading',
        projectName: 'Trading Infrastructure',
        projectDescription: 'Agreed implementation scope.\n\nPayment schedule: 50% deposit',
      }),
      expect.objectContaining({ idempotencyKey: expect.stringMatching(/^admin-/), deferNowPaymentsInvoice: true }),
    );
    expect(result).toEqual(expect.objectContaining({ ok: true, orderId: 'MKETY-ENT-1', provider: 'nowpayments' }));
    expect(mockedSendPlatformMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'buyer@example.com',
        subject: 'Your Mkety Trading Infrastructure payment link is ready',
        idempotencyKey: 'enterprise-payment-link:MKETY-ENT-1',
      }),
    );
    expect(result.notificationQueued).toBe(true);
  });

  it('returns the created link even when Mkety Mail cannot queue the notification', async () => {
    mockedRequireAccess.mockResolvedValue({ userId: 'admin-1', email: 'admin@mkety.com' } as never);
    mockedCreateCheckout.mockResolvedValue({
      orderId: 'MKETY-ENT-2',
      provider: 'kora',
      redirectUrl: 'https://checkout.example/enterprise-2',
      status: 'checkout_created',
    });
    mockedSendPlatformMail.mockRejectedValue(new Error('mail queue unavailable'));

    const result = await createEnterprisePaymentLink('mkety', {
      fullName: 'Enterprise Customer',
      companyName: 'Customer Ltd',
      email: 'buyer@example.com',
      projectName: 'Custom Project',
      amount: '1000.00',
      provider: 'kora',
    });

    expect(result).toEqual(expect.objectContaining({ orderId: 'MKETY-ENT-2', notificationQueued: false }));
  });

  it('does not create a checkout when admin authorization fails', async () => {
    mockedRequireAccess.mockRejectedValue(new Error('Forbidden'));

    await expect(
      createEnterprisePaymentLink('mkety', {
        fullName: 'Enterprise Customer',
        companyName: 'Customer Ltd',
        email: 'buyer@example.com',
        projectName: 'Custom Project',
        amount: '1000.00',
        provider: 'flutterwave',
      }),
    ).rejects.toThrow('Forbidden');

    expect(mockedCreateCheckout).not.toHaveBeenCalled();
  });
});
