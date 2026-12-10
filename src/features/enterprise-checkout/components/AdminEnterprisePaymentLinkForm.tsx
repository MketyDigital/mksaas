'use client';

import { useState, useTransition } from 'react';

import { createEnterprisePaymentLink } from '@/features/enterprise-checkout/server/admin-actions';

interface AdminEnterprisePaymentLinkFormProps {
  tenant: string;
  providers: Array<'nowpayments' | 'flutterwave' | 'kora'>;
}

export function AdminEnterprisePaymentLinkForm({ tenant, providers }: AdminEnterprisePaymentLinkFormProps) {
  const [provider, setProvider] = useState<'nowpayments' | 'flutterwave' | 'kora'>(providers[0] ?? 'nowpayments');
  const [result, setResult] = useState<{ orderId: string; redirectUrl: string; notificationQueued: boolean } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const fieldClass =
    'w-full rounded-xl border border-border bg-background px-4 py-3 text-sm outline-none transition focus:border-primary';

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setResult(null);

    if (!providers.includes(provider)) {
      setError('No payment provider is currently configured for Enterprise checkout.');
      return;
    }

    const form = new FormData(event.currentTarget);

    startTransition(async () => {
      try {
        const created = await createEnterprisePaymentLink(tenant, {
          fullName: String(form.get('fullName') ?? ''),
          companyName: String(form.get('companyName') ?? ''),
          email: String(form.get('email') ?? ''),
          phone: String(form.get('phone') ?? ''),
          country: String(form.get('country') ?? ''),
          scopeId: String(form.get('scopeId') ?? 'enterprise'),
          projectName: String(form.get('projectName') ?? ''),
          projectDescription: String(form.get('projectDescription') ?? ''),
          amount: String(form.get('amount') ?? ''),
          provider,
          installmentLabel: String(form.get('installmentLabel') ?? ''),
        });
        setResult({
          orderId: created.orderId,
          redirectUrl: created.redirectUrl,
          notificationQueued: created.notificationQueued,
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Unable to create Enterprise payment link.');
      }
    });
  }

  async function copyLink() {
    if (!result?.redirectUrl) return;
    await navigator.clipboard.writeText(result.redirectUrl);
  }

  return (
    <form onSubmit={submit} className="space-y-6 rounded-2xl border bg-card p-6 shadow-sm">
      <div>
        <h2 className="text-xl font-semibold">Issue negotiated payment link</h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Enter only the amount agreed with the customer. For deposits or milestones, issue one link per installment
          amount. Create the link, copy it, and send it to the customer. Fulfilment remains separate until payment is
          verified.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <label className="text-sm font-medium">
          Customer name
          <input className={`${fieldClass} mt-2`} name="fullName" required maxLength={120} />
        </label>
        <label className="text-sm font-medium">
          Company / organization
          <input className={`${fieldClass} mt-2`} name="companyName" required maxLength={160} />
        </label>
        <label className="text-sm font-medium">
          Email
          <input className={`${fieldClass} mt-2`} name="email" type="email" required maxLength={254} />
        </label>
        <label className="text-sm font-medium">
          Phone
          <input className={`${fieldClass} mt-2`} name="phone" maxLength={50} />
        </label>
        <label className="text-sm font-medium">
          Country / region
          <input className={`${fieldClass} mt-2`} name="country" maxLength={120} />
        </label>
        <label className="text-sm font-medium">
          Enterprise scope
          <select className={`${fieldClass} mt-2`} name="scopeId" defaultValue="trading">
            <option value="trading">Trading Workspace / Infrastructure</option>
            <option value="ai">Custom AI Solution</option>
            <option value="automation">Automation & Integrations</option>
            <option value="application">Custom Application</option>
            <option value="infrastructure">Infrastructure & Deployment</option>
            <option value="enterprise">Other Enterprise Project</option>
          </select>
        </label>
      </div>

      <label className="block text-sm font-medium">
        Project / agreement name
        <input className={`${fieldClass} mt-2`} name="projectName" required maxLength={180} />
      </label>
      <label className="block text-sm font-medium">
        Payment stage
        <input
          className={`${fieldClass} mt-2`}
          name="installmentLabel"
          maxLength={160}
          placeholder="e.g. 50% deposit, milestone 2, final balance"
        />
      </label>
      <label className="block text-sm font-medium">
        Internal/customer-facing scope note
        <textarea className={`${fieldClass} mt-2 min-h-28`} name="projectDescription" maxLength={5000} />
      </label>
      <label className="block text-sm font-medium">
        Exact amount to collect (USD)
        <div className="mt-2 flex items-center rounded-xl border border-border bg-background">
          <span className="pl-4 text-muted-foreground">$</span>
          <input
            className="w-full bg-transparent px-2 py-3 outline-none"
            name="amount"
            inputMode="decimal"
            required
            placeholder="2500.00"
          />
        </div>
      </label>

      <fieldset>
        <legend className="text-sm font-medium">Customer payment method</legend>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          {providers.includes('nowpayments') ? (
            <button
              type="button"
              onClick={() => setProvider('nowpayments')}
              className={`rounded-xl border p-4 text-left ${provider === 'nowpayments' ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <span className="font-semibold">Crypto checkout</span>
              <span className="mt-1 block text-sm text-muted-foreground">Create a secure crypto payment link.</span>
            </button>
          ) : null}
          {providers.includes('flutterwave') ? (
            <button
              type="button"
              onClick={() => setProvider('flutterwave')}
              className={`rounded-xl border p-4 text-left ${provider === 'flutterwave' ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <span className="font-semibold">Flutterwave Inline</span>
              <span className="mt-1 block text-sm text-muted-foreground">
                Open Flutterwave securely over the Mkety payment page.
              </span>
            </button>
          ) : null}
          {providers.includes('kora') ? (
            <button
              type="button"
              onClick={() => setProvider('kora')}
              className={`rounded-xl border p-4 text-left ${provider === 'kora' ? 'border-primary bg-primary/5' : 'border-border'}`}
            >
              <span className="font-semibold">Card / bank via Kora</span>
              <span className="mt-1 block text-sm text-muted-foreground">
                Open Kora securely inside the Mkety payment page.
              </span>
            </button>
          ) : null}
        </div>
      </fieldset>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
        >
          {error}
        </div>
      ) : null}

      {result ? (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <p className="text-sm font-semibold">Payment link created</p>
          <p className="mt-1 text-xs text-muted-foreground">Order: {result.orderId}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {result.notificationQueued
              ? 'A copy of the agreement and payment link was emailed to the customer.'
              : 'The link is ready, but the email could not be queued. Copy it and share it with the customer.'}
          </p>
          <div className="mt-3 break-all rounded-lg bg-background p-3 text-xs">{result.redirectUrl}</div>
          <button type="button" onClick={copyLink} className="mt-3 rounded-lg border px-3 py-2 text-sm font-medium">
            Copy payment link
          </button>
        </div>
      ) : null}

      <div className="rounded-xl bg-muted/50 p-4 text-xs leading-5 text-muted-foreground">
        Creating or paying this link does not automatically grant a subscription, wallet balance, credits,
        infrastructure, or workspace entitlement. Payment must be verified and fulfillment/access remains a separate
        controlled step.
      </div>

      <button
        disabled={isPending || providers.length === 0}
        className="w-full rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground disabled:opacity-60"
      >
        {providers.length === 0
          ? 'No payment provider configured'
          : isPending
            ? 'Creating payment link…'
            : 'Create payment link'}
      </button>
    </form>
  );
}
