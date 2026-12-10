/** @jest-environment node */

const mockPaymentSettings = jest.fn();
const mockRequestDatabase = jest.fn();

jest.mock('@/shared/db/request', () => ({ withRequestDatabase: mockRequestDatabase }));

jest.mock('@/features/payments/settings', () => ({
  getMketyPaymentSettings: mockPaymentSettings,
}));

import { POST } from './route';

describe('POST /api/payments/flutterwave/start', () => {
  const previousBroker = process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET;
  const previousStandardSecret = process.env.FLUTTERWAVE_STANDARD_SECRET_KEY;
  const previousStandardHash = process.env.FLUTTERWAVE_STANDARD_WEBHOOK_HASH;
  const previousPublicKey = process.env.FLUTTERWAVE_PUBLIC_KEY;
  const previousFetch = global.fetch;

  beforeEach(() => {
    jest.resetAllMocks();
    mockRequestDatabase.mockImplementation((work: () => Promise<unknown>) => work());
    process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET = 'x'.repeat(40);
    process.env.FLUTTERWAVE_STANDARD_SECRET_KEY = 'FLWSECK_TEST-example';
    process.env.FLUTTERWAVE_STANDARD_WEBHOOK_HASH = 'standard-hash';
    process.env.FLUTTERWAVE_PUBLIC_KEY = 'FLWPUBK_TEST-example';
    mockPaymentSettings.mockResolvedValue({
      baseCurrency: 'USD',
      nowpayments: { checkoutExperience: 'hosted' },
      flutterwave: {
        checkoutExperience: 'inline',
        fxRates: { NGN: '1500', GHS: '15', KES: '130' },
        fxMarkupBps: 0,
      },
      kora: { checkoutExperience: 'embedded' },
    });
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 'success',
        data: { link: 'https://checkout.flutterwave.com/v3/hosted/pay/example' },
      }),
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = previousFetch;
  });

  afterAll(() => {
    process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET = previousBroker;
    process.env.FLUTTERWAVE_STANDARD_SECRET_KEY = previousStandardSecret;
    process.env.FLUTTERWAVE_STANDARD_WEBHOOK_HASH = previousStandardHash;
    process.env.FLUTTERWAVE_PUBLIC_KEY = previousPublicKey;
  });

  function request(secret = 'x'.repeat(40)) {
    return new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 39.99,
        requested_payment_currency: 'USD',
        email: 'billing@example.com',
        customer_name: 'Example Business',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://media.mkety.com/billing?payment=processing&provider=flutterwave',
      }),
    });
  }

  it('rejects callers without the internal broker secret', async () => {
    const response = await POST(request('wrong-secret'));
    expect(response.status).toBe(401);
    expect(mockRequestDatabase).not.toHaveBeenCalled();
  });

  it('creates a hosted Flutterwave v3 checkout for the Media handoff', async () => {
    const response = await POST(request());
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(mockRequestDatabase).not.toHaveBeenCalled();
    expect(payload).toMatchObject({
      success: true,
      reference: 'MKM-A83K27',
      canonical_currency: 'USD',
      provider_currency: 'USD',
      currency: 'USD',
      checkout_currency: 'USD',
      amount: 39.99,
      checkout_amount: 39.99,
      checkout_url: 'https://checkout.flutterwave.com/v3/hosted/pay/example',
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.flutterwave.com/v3/payments',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('creates a hosted Flutterwave checkout for Assist using only the stable Assist return host', async () => {
    const assistRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'assist',
        reference: 'ASSIST-MKA-A83K27',
        canonical_amount_usd: 5,
        requested_payment_currency: 'USD',
        email: 'owner@example.com',
        customer_name: 'Example Assist Customer',
        checkout_id: 'chk_1',
        redirect_url: 'https://mkety-assist.mkety.app/payment/return?reference=ASSIST-MKA-A83K27',
        checkout_experience: 'hosted',
      }),
    });

    const response = await POST(assistRequest);
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(mockRequestDatabase).not.toHaveBeenCalled();
    expect(payload).toMatchObject({
      success: true,
      reference: 'ASSIST-MKA-A83K27',
      checkout_url: 'https://checkout.flutterwave.com/v3/hosted/pay/example',
    });
  });

  it('opens a request-scoped database for Platform checkout', async () => {
    const platformRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: { authorization: `Bearer ${'x'.repeat(40)}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        source: 'saas', reference: 'SAAS-MKS-A83K27', canonical_amount_usd: 5,
        requested_payment_currency: 'USD', email: 'owner@example.com',
        checkout_id: 'checkout-1', redirect_url: 'https://app.mkety.com/app/acme',
      }),
    });
    expect((await POST(platformRequest)).status).toBe(200);
    expect(mockRequestDatabase).toHaveBeenCalledTimes(1);
  });

  it('returns a signed Flutterwave Inline payload for Media without exposing the secret key', async () => {
    const inlineRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 39.99,
        requested_payment_currency: 'USD',
        email: 'billing@example.com',
        customer_name: 'Example Business',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://media.mkety.com/billing?payment=processing&provider=flutterwave',
        checkout_experience: 'inline',
      }),
    });

    const response = await POST(inlineRequest);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      success: true,
      checkout_experience: 'inline',
      reference: 'MKM-A83K27',
      checkout_amount: 39.99,
      checkout_currency: 'USD',
      inline: {
        publicKey: 'FLWPUBK_TEST-example',
        reference: 'MKM-A83K27',
        amount: 39.99,
        currency: 'USD',
        email: 'billing@example.com',
        redirectPath: '/billing?payment=processing&provider=flutterwave',
      },
    });
    expect(typeof payload.inline.payloadHash).toBe('string');
    expect(payload.inline.secretKey).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('quotes the Media handoff from database-managed local collection pricing', async () => {
    const ngnRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 39.99,
        requested_payment_currency: 'NGN',
        email: 'billing@example.com',
        customer_name: 'Example Business',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://media.mkety.com/billing?payment=processing&provider=flutterwave',
      }),
    });

    const response = await POST(ngnRequest);
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      amount: 59985,
      checkout_amount: 59985,
      currency: 'NGN',
      checkout_currency: 'NGN',
      fx_rate: '1500',
      fx_markup_bps: 0,
      fx_source: 'configured',
    });

    const [, init] = (global.fetch as jest.Mock).mock.calls[0];
    const checkoutBody = JSON.parse(init.body);
    expect(checkoutBody).toMatchObject({
      amount: '59985.00',
      currency: 'NGN',
      tx_ref: 'MKM-A83K27',
      meta: expect.objectContaining({
        source: 'media',
        provider_currency: 'NGN',
        fx_rate: '1500',
        fx_markup_bps: 0,
        fx_source: 'configured',
      }),
    });
  });

  it('applies the configured FX markup before the provider checkout is created', async () => {
    mockPaymentSettings.mockResolvedValue({
      baseCurrency: 'USD',
      nowpayments: { checkoutExperience: 'hosted' },
      flutterwave: {
        checkoutExperience: 'inline',
        fxRates: { NGN: '1500' },
        fxMarkupBps: 200,
      },
      kora: { checkoutExperience: 'embedded' },
    });

    const ngnRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 10,
        requested_payment_currency: 'NGN',
        email: 'billing@example.com',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://media.mkety.com/billing?payment=processing&provider=flutterwave',
      }),
    });

    const response = await POST(ngnRequest);
    const payload = await response.json();
    expect(response.status).toBe(200);
    expect(payload).toMatchObject({
      checkout_amount: 15300,
      checkout_currency: 'NGN',
      fx_markup_bps: 200,
    });
  });

  it('fails closed when Media requests a collection currency without an approved Mkety FX rate', async () => {
    mockPaymentSettings.mockResolvedValue({
      baseCurrency: 'USD',
      nowpayments: { checkoutExperience: 'hosted' },
      flutterwave: {
        checkoutExperience: 'inline',
        fxRates: {},
        fxMarkupBps: 0,
      },
      kora: { checkoutExperience: 'embedded' },
    });

    const ngnRequest = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 39.99,
        requested_payment_currency: 'NGN',
        email: 'billing@example.com',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://media.mkety.com/billing?payment=processing&provider=flutterwave',
      }),
    });

    const response = await POST(ngnRequest);
    expect(response.status).toBe(502);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('rejects redirects outside the owning Mkety product', async () => {
    const requestWithBadRedirect = new Request('https://mkety.com/api/payments/flutterwave/start', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${'x'.repeat(40)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        source: 'media',
        reference: 'MKM-A83K27',
        canonical_amount_usd: 39.99,
        requested_payment_currency: 'USD',
        email: 'billing@example.com',
        invoice_id: 'invoice-1',
        tenant_id: 'tenant-1',
        redirect_url: 'https://evil.example/steal',
      }),
    });

    const response = await POST(requestWithBadRedirect);
    expect(response.status).toBe(400);
  });
});
