import { and, eq } from 'drizzle-orm';

import { createEnterpriseAiContractCheckout } from '@/features/ai-runtime/server/enterprise-contracts';
import { createFlutterwaveBillingAdapter } from '@/features/billing/gateways/flutterwave';
import { createKoraBillingAdapter } from '@/features/billing/gateways/kora';
import { createNowPaymentsBillingAdapter } from '@/features/billing/gateways/nowpayments';
import { getConfiguredMketyFxRates, getEnabledMketyFlutterwaveCurrencies } from '@/features/payments/flutterwave-standard';
import { getAvailableMketyPaymentProviders } from '@/features/payments/provider-availability';
import { buildTenantPaymentReturnPath } from '@/features/payments/return-path';
import { getMketyPaymentSettings } from '@/features/payments/settings';
import { db } from '@/shared/db';
import { withRequestDatabase } from '@/shared/db/request';
import { tenantMemberships } from '@/shared/db/schema';
import { auth } from '@/shared/lib/auth';
import { getTenantBySlug } from '@/shared/lib/tenant';

export async function POST(request: Request, context: { params: Promise<{ tenant: string }> }) {
  return withRequestDatabase(() => createCheckout(request, context));
}

async function createCheckout(request: Request, context: { params: Promise<{ tenant: string }> }) {
  const session = await auth(request);
  if (!session?.user?.id) return Response.json({ success: false, message: 'Unauthorized.' }, { status: 401 });

  const { tenant: tenantSlug } = await context.params;
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) return Response.json({ success: false, message: 'Workspace not found.' }, { status: 404 });

  const membership = await db.query.tenantMemberships.findFirst({
    where: and(
      eq(tenantMemberships.tenantId, tenant.id),
      eq(tenantMemberships.userId, session.user.id),
    ),
    columns: { tenantId: true },
  });
  if (!membership) return Response.json({ success: false, message: 'Forbidden.' }, { status: 403 });

  const contentType = request.headers.get('content-type') ?? '';
  const body = contentType.includes('application/json')
    ? await request.json().catch(() => ({})) as { provider?: string; collectionCurrency?: string; payCurrency?: string; fundingAmountUsd?: string }
    : Object.fromEntries(await request.formData()) as { provider?: string; collectionCurrency?: string; payCurrency?: string; fundingAmountUsd?: string };

  const provider = String(body.provider ?? 'nowpayments');
  const fundingText = String(body.fundingAmountUsd ?? '').trim();
  let fundingAmountMinor: bigint | undefined;
  if (fundingText) {
    const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(fundingText);
    if (!match) return Response.json({ success: false, message: 'Enter a valid funding amount.' }, { status: 400 });
    fundingAmountMinor = BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0') || '0');
    if (fundingAmountMinor <= 0n) return Response.json({ success: false, message: 'Funding amount must be greater than zero.' }, { status: 400 });
  }
  const paymentSettings = await getMketyPaymentSettings();
  const enabledFlutterwaveCurrencies = getEnabledMketyFlutterwaveCurrencies(paymentSettings.flutterwave.fxRates);
  const availableProviders = getAvailableMketyPaymentProviders({
    nowpayments: {
      apiKey: process.env.NOWPAYMENTS_API_KEY,
      ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET,
    },
    flutterwave: {
      brokerSecret: process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET,
      collectionCurrencies: enabledFlutterwaveCurrencies,
      hasConfiguredCurrencyQuote: Object.keys(getConfiguredMketyFxRates(paymentSettings.flutterwave.fxRates)).length > 0,
    },
    kora: { publicKey: process.env.KORA_PUBLIC_KEY, secretKey: process.env.KORA_SECRET_KEY },
  });
  const isAvailable = availableProviders.some((option) => option.provider === provider);
  const adapter = isAvailable
    ? provider === 'nowpayments'
      ? createNowPaymentsBillingAdapter({
          apiKey: process.env.NOWPAYMENTS_API_KEY!,
          ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET!,
        })
      : provider === 'flutterwave'
        ? createFlutterwaveBillingAdapter({ brokerSecret: process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET! })
        : provider === 'kora'
          ? createKoraBillingAdapter({
              publicKey: process.env.KORA_PUBLIC_KEY!,
              secretKey: process.env.KORA_SECRET_KEY!,
            })
          : null
    : null;
  if (!adapter) {
    return Response.json({ success: false, message: 'Selected payment method is not configured.' }, { status: 503 });
  }
  const collectionCurrency = String(body.collectionCurrency ?? 'USD');
  if (provider === 'flutterwave' && !enabledFlutterwaveCurrencies.includes(collectionCurrency as (typeof enabledFlutterwaveCurrencies)[number])) {
    return Response.json({ success: false, message: 'Selected Flutterwave currency is not configured.' }, { status: 400 });
  }

  const origin = new URL(request.url).origin;

  try {
    const checkout = await createEnterpriseAiContractCheckout({
      tenantId: tenant.id,
      adapter,
      returnUrl: new URL(
        buildTenantPaymentReturnPath({ tenantSlug, surface: 'enterprise-ai', state: 'returned' }),
        origin,
      ).toString(),
      cancelUrl: new URL(
        buildTenantPaymentReturnPath({ tenantSlug, surface: 'enterprise-ai', state: 'cancelled' }),
        origin,
      ).toString(),
      customer: session.user.email
        ? { email: session.user.email, name: session.user.name ?? undefined }
        : undefined,
      collectionCurrency: provider === 'flutterwave' ? collectionCurrency : undefined,
      payCurrency: provider === 'nowpayments' ? String(body.payCurrency ?? '') : undefined,
      fundingAmountMinor,
    });

    if (!contentType.includes('application/json')) {
      return Response.redirect(checkout.checkoutUrl, 303);
    }

    return Response.json({
      success: true,
      checkoutId: checkout.checkoutId,
      checkoutUrl: checkout.checkoutUrl,
      provider: checkout.provider,
      amountExpectedMinor: checkout.amountExpectedMinor.toString(),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Enterprise AI checkout could not be created.';
    return Response.json({ success: false, message }, { status: /already has a current/i.test(message) ? 409 : 502 });
  }
}
