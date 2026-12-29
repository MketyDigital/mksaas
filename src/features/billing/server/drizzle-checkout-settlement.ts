import { and, eq, ne, notInArray, or } from 'drizzle-orm';

import { db } from '@/shared/db';
import {
  billingCheckouts,
  billingSubscriptions,
} from '@/shared/db/schema';

export interface BillingCheckoutSettlementContext {
  checkoutId: string;
  tenantId: string;
  subscriptionId: string;
  billingPeriodId: string;
  amountExpectedMinor: bigint;
  currency: string;
  providerAmountExpectedMinor: bigint | null;
  providerCurrency: string | null;
  providerPayCurrency: string | null;
  provider: string;
  purpose: string;
  status?: string;
}

export async function findBillingCheckoutSettlementContext(
  checkoutId: string,
): Promise<BillingCheckoutSettlementContext | null> {
  const [checkout] = await db
    .select({
      checkoutId: billingCheckouts.id,
      tenantId: billingCheckouts.tenantId,
      subscriptionId: billingCheckouts.subscriptionId,
      billingPeriodId: billingCheckouts.billingPeriodId,
      amountExpectedMinor: billingCheckouts.amountExpectedMinor,
      currency: billingCheckouts.currency,
      providerAmountExpectedMinor: billingCheckouts.providerAmountExpectedMinor,
      providerCurrency: billingCheckouts.providerCurrency,
      providerPayCurrency: billingCheckouts.providerPayCurrency,
      provider: billingCheckouts.provider,
      purpose: billingCheckouts.purpose,
      status: billingCheckouts.status,
    })
    .from(billingCheckouts)
    .where(eq(billingCheckouts.id, checkoutId))
    .limit(1);

  return checkout ?? null;
}

export async function markBillingCheckoutAwaitingConfirmation(
  checkoutId: string,
  updatedAt: Date,
): Promise<void> {
  await db
    .update(billingCheckouts)
    .set({ status: 'awaiting_confirmation', updatedAt })
    .where(and(eq(billingCheckouts.id, checkoutId), or(ne(billingCheckouts.purpose, 'product_contract_funding'),
      notInArray(billingCheckouts.status, ['completed', 'refunded']))));
}

export async function markBillingCheckoutCompleted(
  checkoutId: string,
  updatedAt: Date,
): Promise<void> {
  await db
    .update(billingCheckouts)
    .set({ status: 'completed', updatedAt })
    .where(and(eq(billingCheckouts.id, checkoutId), ne(billingCheckouts.status, 'refunded')));
}

export async function markBillingCheckoutFailedOnly(
  checkoutId: string,
  updatedAt: Date,
): Promise<void> {
  await db.update(billingCheckouts)
    .set({ status: 'failed', updatedAt })
    .where(and(eq(billingCheckouts.id, checkoutId), or(ne(billingCheckouts.purpose, 'product_contract_funding'),
      notInArray(billingCheckouts.status, ['completed', 'refunded']))));
}

export async function markBillingCheckoutTerminalFailure(
  checkoutId: string,
  subscriptionId: string,
  reason: string,
  updatedAt: Date,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(billingCheckouts)
      .set({ status: 'failed', updatedAt })
      .where(eq(billingCheckouts.id, checkoutId));

    await tx
      .update(billingSubscriptions)
      .set({
        status: 'cancelled',
        cancelledAt: updatedAt,
        cancellationReason: reason,
        updatedAt,
      })
      .where(eq(billingSubscriptions.id, subscriptionId));
  });
}
