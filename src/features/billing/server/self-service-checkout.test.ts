import { createSelfServiceCheckout, type SelfServiceCheckoutRepository } from './self-service-checkout';
import { NOWPAYMENTS_CAPABILITIES } from '../gateways/nowpayments-capabilities';
import type { BillingGatewayAdapter } from '../gateways/types';

function repository(): SelfServiceCheckoutRepository & {
  ready: jest.Mock;
  failed: jest.Mock;
} {
  const ready = jest.fn();
  const failed = jest.fn();
  return {
    ready,
    failed,
    async prepareCheckout() {
      return {
        checkoutId: 'checkout-1',
        tenantId: 'tenant-1',
        subscriptionId: 'subscription-1',
        billingPeriodId: 'period-1',
        amountExpectedMinor: 4842n,
        currency: 'USD',
      };
    },
    markCheckoutReady: ready,
    markCheckoutFailed: failed,
  };
}

function adapter(overrides: Partial<BillingGatewayAdapter> = {}): BillingGatewayAdapter {
  return {
    provider: 'nowpayments',
    capabilities: NOWPAYMENTS_CAPABILITIES,
    async createCheckout() {
      return {
        provider: 'nowpayments',
        providerCheckoutId: 'provider-1',
        checkoutUrl: 'https://pay.example/checkout',
      };
    },
    async verifyIncomingEvent() {
      throw new Error('unused');
    },
    normalizeSettlement() {
      throw new Error('unused');
    },
    ...overrides,
  };
}

describe('createSelfServiceCheckout', () => {
  it('resumes an existing matching checkout without creating another provider payment', async () => {
    const repo = repository();
    repo.prepareCheckout = jest.fn().mockResolvedValue({
      checkoutId: 'checkout-1', tenantId: 'tenant-1', subscriptionId: 'subscription-1',
      billingPeriodId: 'period-1', amountExpectedMinor: 4842n, currency: 'USD',
      resumeUrl: 'https://pay.example/existing',
    });
    const createCheckout = jest.fn();
    const result = await createSelfServiceCheckout(repo, adapter({ createCheckout }), {
      tenantId: 'tenant-1', planKey: 'ai-workspace', termKey: '3m',
      returnUrl: 'https://mkety.com/payment/success', cancelUrl: 'https://mkety.com/payment/cancelled',
    });
    expect(result.checkoutUrl).toBe('https://pay.example/existing');
    expect(createCheckout).not.toHaveBeenCalled();
    expect(repo.ready).not.toHaveBeenCalled();
  });

  it('uses the server-owned billing amount and persists the provider redirect', async () => {
    const repo = repository();
    const gateway = adapter();

    const result = await createSelfServiceCheckout(repo, gateway, {
      tenantId: 'tenant-1',
      planKey: 'ai-workspace',
      termKey: '3m',
      returnUrl: 'https://mkety.com/payment/success',
      cancelUrl: 'https://mkety.com/payment/cancelled',
      now: new Date('2026-09-18T12:00:00.000Z'),
    });

    expect(result.checkoutUrl).toBe('https://pay.example/checkout');
    expect(repo.ready).toHaveBeenCalledWith(expect.objectContaining({
      checkoutId: 'checkout-1',
      providerCheckoutId: 'provider-1',
    }));
    expect(repo.failed).not.toHaveBeenCalled();
  });

  it('uses the repository-prepared active-version amount without re-pricing from client or bootstrap constants', async () => {
    const repo = repository();
    repo.prepareCheckout = jest.fn().mockResolvedValue({
      checkoutId: 'checkout-1',
      tenantId: 'tenant-1',
      subscriptionId: 'subscription-1',
      billingPeriodId: 'period-1',
      amountExpectedMinor: 5100n,
      currency: 'USD',
    });
    const createCheckout = jest.fn().mockResolvedValue({
      provider: 'nowpayments',
      providerCheckoutId: 'provider-2',
      checkoutUrl: 'https://pay.example/active-version',
    });

    await createSelfServiceCheckout(repo, adapter({ createCheckout }), {
      tenantId: 'tenant-1',
      planKey: 'ai-workspace',
      termKey: '3m',
      returnUrl: 'https://mkety.com/payment/success',
      cancelUrl: 'https://mkety.com/payment/cancelled',
    });

    expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining({
      amountExpectedMinor: 5100n,
      currency: 'USD',
    }));
  });

  it('cancels the pending checkout state when provider invoice creation fails', async () => {
    const repo = repository();
    const gateway = adapter({
      async createCheckout() {
        throw new Error('provider unavailable');
      },
    });

    await expect(createSelfServiceCheckout(repo, gateway, {
      tenantId: 'tenant-1',
      planKey: 'ai-workspace',
      termKey: '3m',
      returnUrl: 'https://mkety.com/payment/success',
      cancelUrl: 'https://mkety.com/payment/cancelled',
    })).rejects.toThrow('provider unavailable');

    expect(repo.failed).toHaveBeenCalledWith(expect.objectContaining({
      checkoutId: 'checkout-1',
      subscriptionId: 'subscription-1',
    }));
  });
});
