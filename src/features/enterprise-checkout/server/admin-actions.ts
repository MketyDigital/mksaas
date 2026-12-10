'use server';

import { revalidatePath } from 'next/cache';

import { enterpriseCheckoutService } from '@/features/enterprise-checkout/server/service';
import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { withServerActionDatabase } from '@/shared/db/server-action';
import { sendPlatformMail } from '@/features/mail/server/platform-sender';

export interface EnterprisePaymentLinkInput {
  fullName: string;
  companyName: string;
  email: string;
  phone?: string;
  country?: string;
  scopeId?: string;
  projectName: string;
  projectDescription?: string;
  amount: string;
  provider: 'nowpayments' | 'flutterwave' | 'kora';
  installmentLabel?: string;
}

export interface EnterprisePaymentLinkResult {
  ok: true;
  orderId: string;
  provider: 'nowpayments' | 'flutterwave' | 'kora';
  redirectUrl: string;
  status: 'checkout_created' | 'awaiting_confirmation';
  notificationQueued: boolean;
}

export async function createEnterprisePaymentLink(
  tenantSlug: string,
  input: EnterprisePaymentLinkInput,
): Promise<EnterprisePaymentLinkResult> {
  return withServerActionDatabase(async () => {
    await requirePlatformControlAccess(tenantSlug);

    const installmentLabel = input.installmentLabel?.trim();
    const projectDescription = [
      input.projectDescription?.trim(),
      installmentLabel ? `Payment schedule: ${installmentLabel}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const result = await enterpriseCheckoutService.createEnterpriseCheckout(
      {
        fullName: input.fullName,
        companyName: input.companyName,
        email: input.email,
        phone: input.phone,
        country: input.country,
        scopeId: input.scopeId || 'enterprise',
        projectName: input.projectName,
        projectDescription,
        amount: input.amount,
        currency: 'USD',
        provider: input.provider,
      },
      {
        idempotencyKey: `admin-${crypto.randomUUID()}`,
        deferNowPaymentsInvoice: input.provider === 'nowpayments',
      },
    );

    const notification = await sendPlatformMail({
      category: 'billing',
      to: input.email,
      subject: `Your Mkety ${input.projectName} payment link is ready`,
      text: [
        `Hello ${input.fullName},`,
        `Your payment link for ${input.projectName} is ready.`,
        `Company: ${input.companyName}.`,
        `Agreed amount: USD ${input.amount}.`,
        installmentLabel ? `Payment stage: ${installmentLabel}.` : '',
        input.projectDescription?.trim() ? `Scope: ${input.projectDescription.trim()}` : '',
        `Payment provider: ${input.provider}.`,
        `Complete payment securely here: ${result.redirectUrl}`,
        'Mkety will begin fulfilment after payment is verified.',
        'If any agreement detail is incorrect, reply to this email before paying.',
      ]
        .filter(Boolean)
        .join('\n\n'),
      idempotencyKey: `enterprise-payment-link:${result.orderId}`,
    }).catch(() => ({ ok: false as const }));

    revalidatePath(`/ops/${tenantSlug}/platform-control/enterprise-payments`);

    return { ok: true, ...result, notificationQueued: notification.ok };
  });
}
