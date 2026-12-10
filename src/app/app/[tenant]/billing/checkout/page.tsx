import { and, eq } from 'drizzle-orm';
import { CheckCircle2, CreditCard } from 'lucide-react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import {
  isSelfServiceBillingPlanKey,
  isSelfServiceBillingTermKey,
  SELF_SERVICE_BILLING_TERMS,
} from '@/features/billing/catalog/self-service-plans';
import { getActiveSelfServiceBillingQuote } from '@/features/billing/server/active-catalog';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { getMketyFlutterwaveMethodLabelsForCurrency } from '@/features/payments/flutterwave-payment-methods';
import { defaultNowPaymentsCurrency, fetchNowPaymentsCurrencies } from '@/features/payments/nowpayments-currencies';
import { isMketyFlutterwaveCollectionCurrency, quoteFlutterwaveCollection } from '@/features/payments/flutterwave-standard';
import {
  getAvailableMketyPaymentProviders,
  getMketyFlutterwaveProviderConfig,
} from '@/features/payments/provider-availability';
import { getMketyPaymentSettings } from '@/features/payments/settings';
import { db } from '@/shared/db';
import { withRequestDatabase } from '@/shared/db/request';
import { tenantMemberships } from '@/shared/db/schema';
import { auth } from '@/shared/lib/auth';
import { getTenantBySlug } from '@/shared/lib/tenant';

interface PageProps {
  params: Promise<{ tenant: string }>;
  searchParams: Promise<{ plan?: string; term?: string; payment?: string; currency?: string; payCurrency?: string }>;
}

export const metadata = {
  title: 'Checkout | Mkety',
  description: 'Complete your Mkety subscription checkout.',
  robots: { index: false, follow: false },
};

function formatUsd(amountMinor: bigint) {
  return `$${(Number(amountMinor) / 100).toFixed(2)}`;
}

export default async function BillingCheckoutPage({ params, searchParams }: PageProps) {
  return withRequestDatabase(() => renderBillingCheckoutPage({ params, searchParams }));
}

async function renderBillingCheckoutPage({ params, searchParams }: PageProps) {
  const session = await auth();
  if (!session?.user?.id) redirect('/login');

  const { tenant: tenantSlug } = await params;
  const tenant = await getTenantBySlug(tenantSlug);
  if (!tenant) notFound();

  const membership = await db.query.tenantMemberships.findFirst({
    columns: { tenantId: true },
    where: and(
      eq(tenantMemberships.tenantId, tenant.id),
      eq(tenantMemberships.userId, session.user.id),
    ),
  });
  if (!membership) notFound();

  const query = await searchParams;
  if (!query.plan || !isSelfServiceBillingPlanKey(query.plan)) notFound();

  const termKey = query.term && isSelfServiceBillingTermKey(query.term) ? query.term : '1m';
  const quote = await getActiveSelfServiceBillingQuote(query.plan, termKey);
  const plan = quote.plan;
  const returned = query.payment === 'returned';
  const cancelled = query.payment === 'cancelled';
  const isMailPlan = plan.key.startsWith('mail-');
  const mailEntitled = isMailPlan && returned
    ? await hasEntitlement({ tenantId: tenant.id, entitlement: 'workspace.mail' })
    : false;
  if (mailEntitled) redirect(`/app/${tenantSlug}/mail?payment=confirmed`);
  const paymentSettings = await getMketyPaymentSettings();
  const flutterwaveConfig = getMketyFlutterwaveProviderConfig(paymentSettings.flutterwave.fxRates);
  const flutterwaveCurrencies = flutterwaveConfig.collectionCurrencies;
  const selectedCurrency = flutterwaveCurrencies.includes(
    query.currency as (typeof flutterwaveCurrencies)[number],
  )
    ? String(query.currency)
    : 'USD';

  let flutterwaveQuote: { amountMinor: bigint; currency: string } | null = null;
  const flutterwaveMethodLabels = getMketyFlutterwaveMethodLabelsForCurrency(selectedCurrency);
  const hasConfiguredFlutterwaveQuote = flutterwaveConfig.hasConfiguredCurrencyQuote;
  const flutterwaveBrokerReady = Boolean(
    process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET && hasConfiguredFlutterwaveQuote,
  );
  if (flutterwaveBrokerReady && isMketyFlutterwaveCollectionCurrency(selectedCurrency)) {
    try {
      flutterwaveQuote = await quoteFlutterwaveCollection({
        canonicalAmountMinor: quote.amountMinor,
        canonicalCurrency: 'USD',
        collectionCurrency: selectedCurrency,
        configuredRates: paymentSettings.flutterwave.fxRates,
        markupBps: paymentSettings.flutterwave.fxMarkupBps,
      });
    } catch {
      flutterwaveQuote = null;
    }
  }

  const paymentProviders = getAvailableMketyPaymentProviders({
    nowpayments: {
      apiKey: process.env.NOWPAYMENTS_API_KEY,
      ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET,
    },
    flutterwave: {
      brokerSecret: process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET,
      collectionCurrencies: flutterwaveQuote ? [selectedCurrency] : [],
      hasConfiguredCurrencyQuote: hasConfiguredFlutterwaveQuote,
    },
    kora: { publicKey: process.env.KORA_PUBLIC_KEY, secretKey: process.env.KORA_SECRET_KEY },
  });
  let nowPaymentsCurrencies: string[] = [];
  if (process.env.NOWPAYMENTS_API_KEY) {
    try {
      nowPaymentsCurrencies = await fetchNowPaymentsCurrencies({ apiKey: process.env.NOWPAYMENTS_API_KEY });
    } catch {
      // Checkout remains available; NOWPayments can show its hosted currency chooser.
    }
  }
  const selectedPayCurrency = nowPaymentsCurrencies.includes(String(query.payCurrency ?? '').toUpperCase())
    ? String(query.payCurrency).toUpperCase()
    : defaultNowPaymentsCurrency(nowPaymentsCurrencies);

  return (
    <main className="min-h-screen bg-muted/20 px-4 py-12">
      <div className="mx-auto max-w-2xl">
        <Link href={`/app/${tenantSlug}`} className="text-sm font-medium text-primary hover:underline">
          ← Back to workspace
        </Link>

        <div className="mt-6 rounded-3xl border bg-card p-7 shadow-sm md:p-9">
          <img src="/mkety-logo.png" alt="Mkety" className="mb-6 h-9 w-auto" />

          {returned ? (
            <div className="mb-6 rounded-2xl border bg-muted/40 p-4 text-sm leading-6">
              Your payment provider has returned you to Mkety. Access is activated only after Mkety receives and verifies the final payment confirmation.
            </div>
          ) : null}

          {cancelled ? (
            <div className="mb-6 rounded-2xl border bg-muted/40 p-4 text-sm leading-6">
              Checkout was cancelled. No subscription access has been activated.
            </div>
          ) : null}

          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Mkety subscription</p>
          <h1 className="mt-2 text-3xl font-bold tracking-tight">{plan.name}</h1>
          <p className="mt-3 text-muted-foreground">{plan.description}</p>

          <div className="mt-7 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {Object.values(SELF_SERVICE_BILLING_TERMS).map((term) => (
              <Link
                key={term.key}
                href={`/app/${tenantSlug}/billing/checkout?plan=${encodeURIComponent(plan.key)}&term=${term.key}`}
                className={term.key === termKey ? 'rounded-xl border border-primary bg-primary/5 p-3 text-center' : 'rounded-xl border p-3 text-center hover:border-primary/50'}
              >
                <span className="block text-sm font-semibold">{term.label}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {term.discountPercent ? `${term.discountPercent}% off` : 'Standard'}
                </span>
              </Link>
            ))}
          </div>

          <div className="mt-7">
            <div className="flex items-end gap-2">
              <span className="text-4xl font-bold">{formatUsd(quote.amountMinor)}</span>
              <span className="pb-1 text-sm text-muted-foreground">total for {quote.term.months} month{quote.term.months === 1 ? '' : 's'}</span>
            </div>
            {quote.term.discountPercent ? (
              <p className="mt-2 text-sm text-muted-foreground">
                {formatUsd(quote.effectiveMonthlyMinor)}/month effective rate · save {formatUsd(quote.savingsMinor)}
              </p>
            ) : null}
          </div>

          <ul className="mt-7 space-y-3 text-sm">
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              Fixed server-verified subscription price
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              Access activates only after verified payment settlement
            </li>
            <li className="flex gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              Billing and entitlement history remain tied to this workspace
            </li>
          </ul>

          {!returned ? (
            <div className="mt-8 space-y-5">
              {quote.plan.source === 'bootstrap' ? (
                <p className="rounded-xl border border-destructive/40 p-4 text-sm" role="alert">
                  This plan is temporarily unavailable for checkout. Please contact Mkety support.
                </p>
              ) : null}
              {flutterwaveBrokerReady ? (
                <div className="rounded-2xl border bg-muted/30 p-4">
                  <p className="text-sm font-medium">Flutterwave payment currency</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Mkety prices remain canonically USD. Choose a configured collection currency; Mkety locks the quoted amount before opening Flutterwave Inline. Mkety does not suppress Flutterwave payment methods: Flutterwave shows every dashboard-enabled or newly approved method that is valid for the selected currency and customer.
                  </p>
                  {flutterwaveQuote ? (
                    <p className="mt-3 text-sm font-semibold">
                      Flutterwave collection amount: {new Intl.NumberFormat('en', {
                        style: 'currency',
                        currency: flutterwaveQuote.currency,
                        maximumFractionDigits: 2,
                      }).format(Number(flutterwaveQuote.amountMinor) / 100)}
                    </p>
                  ) : (
                    <p className="mt-3 text-sm text-muted-foreground">
                      A Mkety collection rate is not currently configured for {selectedCurrency}. Choose another currency or use another payment method.
                    </p>
                  )}
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    Typical eligible rails for {selectedCurrency}: {flutterwaveMethodLabels.join(', ')}. Final availability
                    is determined live by Flutterwave account approval, currency, customer location/device and provider rules.
                  </p>
                  <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
                    {flutterwaveCurrencies.map((currency) => (
                      <Link
                        key={currency}
                        href={`/app/${tenantSlug}/billing/checkout?plan=${encodeURIComponent(plan.key)}&term=${termKey}&currency=${currency}`}
                        className={currency === selectedCurrency ? 'rounded-lg border border-primary bg-primary/5 px-2 py-2 text-center text-xs font-semibold' : 'rounded-lg border px-2 py-2 text-center text-xs hover:border-primary/50'}
                      >
                        {currency}
                      </Link>
                    ))}
                  </div>
                </div>
              ) : null}

              {paymentProviders.some((provider) => provider.provider === 'nowpayments') ? (
                <div className="rounded-2xl border bg-muted/30 p-4">
                  <p className="text-sm font-medium">NOWPayments cryptocurrency and network</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Your subscription price stays in USD. NOWPayments locks the live crypto quote for the invoice and shows the final amount and customer-paid network fees before payment confirmation.
                  </p>
                  {nowPaymentsCurrencies.length ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {nowPaymentsCurrencies.map((currency) => (
                        <Link
                          key={currency}
                          href={`/app/${tenantSlug}/billing/checkout?plan=${encodeURIComponent(plan.key)}&term=${termKey}&payCurrency=${currency}`}
                          className={currency === selectedPayCurrency ? 'rounded-lg border border-primary bg-primary/5 px-3 py-2 text-xs font-semibold' : 'rounded-lg border px-3 py-2 text-xs hover:border-primary/50'}
                        >
                          {currency}
                        </Link>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-muted-foreground">Live network choices are temporarily unavailable; NOWPayments will show its current options in hosted checkout.</p>
                  )}
                </div>
              ) : null}

              {quote.plan.source === 'database' && paymentProviders.length ? paymentProviders.map((provider, index) => (
                <form key={provider.provider} action={`/api/tenants/${tenantSlug}/billing/checkout`} method="post">
                  <input type="hidden" name="planKey" value={plan.key} />
                  <input type="hidden" name="termKey" value={termKey} />
                  <input type="hidden" name="provider" value={provider.provider} />
                  {provider.provider === 'flutterwave' ? (
                    <input type="hidden" name="collectionCurrency" value={selectedCurrency} />
                  ) : null}
                  {provider.provider === 'nowpayments' && selectedPayCurrency ? (
                    <input type="hidden" name="payCurrency" value={selectedPayCurrency} />
                  ) : null}
                  <button
                    type="submit"
                    className={index === 0
                      ? "inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground transition hover:opacity-95"
                      : "inline-flex w-full items-center justify-center gap-2 rounded-xl border px-5 py-3 font-semibold transition hover:border-primary/60"}
                  >
                    <CreditCard className="h-4 w-4" />
                    Continue to secure payment · {provider.label}
                  </button>
                  <p className="mt-1 text-center text-xs text-muted-foreground">{provider.detail}</p>
                </form>
              )) : quote.plan.source === 'database' ? (
                <p className="rounded-xl border bg-muted/40 p-4 text-center text-sm text-muted-foreground">
                  Secure payment methods are temporarily unavailable.
                </p>
              ) : null}
            </div>
          ) : (
            <Link
              href={isMailPlan ? `/app/${tenantSlug}/billing/checkout?plan=${encodeURIComponent(plan.key)}&term=${termKey}&payment=returned` : `/app/${tenantSlug}`}
              className="mt-8 inline-flex w-full items-center justify-center rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground"
            >
              {isMailPlan ? 'Check Mail activation' : 'Return to workspace'}
            </Link>
          )}

          <p className="mt-4 text-center text-xs leading-5 text-muted-foreground">
            Returning from the payment page does not by itself activate access. Mkety waits for verified provider confirmation.
          </p>
        </div>
      </div>
    </main>
  );
}
