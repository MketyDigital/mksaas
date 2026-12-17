import { and, eq, inArray } from 'drizzle-orm';

import type { BillingGatewayAdapter } from '@/features/billing/gateways/types';
import { createMketyPaymentReference } from '@/features/payments/reference';
import type { Database } from '@/shared/db';
import { billingCheckouts, billingSettlements, billingSubscriptions, productContracts, productEngagements } from '@/shared/db/schema';

import { type ContractScope, createProductContractService } from './service';

export async function startProductContractCheckout(database: Database, scope: ContractScope, contractId: string,
  amountMinor: bigint, adapter: BillingGatewayAdapter, returnUrl: string) {
  const checkout = await createProductContractService(database).prepareCheckout(scope, contractId, adapter.provider, amountMinor);
  const gateway = await adapter.createCheckout({ checkoutId: checkout.id, tenantId: checkout.tenantId,
    subscriptionId: checkout.subscriptionId, billingPeriodId: checkout.billingPeriodId,
    amountExpectedMinor: amountMinor, currency: checkout.currency, returnUrl, cancelUrl: returnUrl });
  const url = new URL(gateway.checkoutUrl);
  if (gateway.provider !== checkout.provider || url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Invalid gateway checkout.');
  }
  await database.update(billingCheckouts).set({
    checkoutUrl: url.toString(), providerCheckoutId: gateway.providerCheckoutId,
    providerAmountExpectedMinor: gateway.providerAmountExpectedMinor, providerCurrency: gateway.providerCurrency,
    providerPayCurrency: gateway.providerPayCurrency, status: 'redirected',
  }).where(and(eq(billingCheckouts.id, checkout.id), eq(billingCheckouts.status, 'created')));
  return { id: checkout.id, url: url.toString() };
}

type ContractDatabase = Pick<Database, 'select' | 'transaction'>;

async function findPaymentTarget(database: Pick<Database, 'select'>, checkoutId: string) {
  const [target] = await database.select({ tenantId: productEngagements.tenantId, productKey: productEngagements.productKey,
    engagementId: productEngagements.id, contractId: productContracts.id,
  }).from(billingCheckouts)
    .innerJoin(billingSubscriptions, eq(billingSubscriptions.id, billingCheckouts.subscriptionId))
    .innerJoin(productContracts, eq(productContracts.planVersionId, billingSubscriptions.planVersionId))
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(eq(billingCheckouts.id, checkoutId), eq(billingCheckouts.purpose, 'product_contract_funding')));
  if (!target) throw new Error('Product contract payment target is unavailable.');
  return target;
}

/** Runs after the existing signed gateway settlement path applies the receipt. */
export async function allocateVerifiedContractPayment(database: ContractDatabase, checkoutId: string, settlementId: string, now: Date) {
  const { contractId, ...scope } = await findPaymentTarget(database, checkoutId);
  return createProductContractService(database).recordFunding(scope, contractId, checkoutId, settlementId, now);
}

/** Accept only a signed, terminal refund notification for this checkout. */
export async function recordVerifiedProductContractRefund(database: ContractDatabase, checkoutId: string,
  providerPaymentId: string, now: Date) {
  if (!providerPaymentId || providerPaymentId.length > 128) throw new Error('Refund payment identity is required.');
  return database.transaction(async (tx) => {
    const target = await findPaymentTarget(tx, checkoutId);
    await tx.select({ id: productEngagements.id }).from(productEngagements)
      .where(eq(productEngagements.id, target.engagementId)).for('update');
    const [checkout] = await tx.select().from(billingCheckouts).where(and(eq(billingCheckouts.id, checkoutId),
      eq(billingCheckouts.tenantId, target.tenantId), eq(billingCheckouts.provider, 'nowpayments'),
      eq(billingCheckouts.purpose, 'product_contract_funding'))).for('update');
    if (!checkout) throw new Error('Refund checkout is unavailable.');
    const reference = createMketyPaymentReference('saas', checkoutId);
    const [priorRefund] = await tx.select({ paymentId: billingSettlements.providerPaymentId }).from(billingSettlements).where(and(
      eq(billingSettlements.provider, checkout.provider), eq(billingSettlements.settlementType, 'product_contract_refund'),
      eq(billingSettlements.billingPeriodId, checkout.billingPeriodId), eq(billingSettlements.rawReference, reference),
    ));
    if (priorRefund) {
      if (priorRefund.paymentId !== providerPaymentId) throw new Error('Refund payment identity does not match.');
      return 'duplicate';
    }
    const [payment] = await tx.select().from(billingSettlements).where(and(
      eq(billingSettlements.provider, 'nowpayments'), eq(billingSettlements.settlementType, 'payment'),
      eq(billingSettlements.rawReference, reference), eq(billingSettlements.billingPeriodId, checkout.billingPeriodId),
      eq(billingSettlements.subscriptionId, checkout.subscriptionId), eq(billingSettlements.tenantId, checkout.tenantId),
    ));
    if (payment && payment.providerPaymentId !== providerPaymentId) throw new Error('Refund payment identity does not match.');
    const [recorded] = await tx.insert(billingSettlements).values({
      tenantId: checkout.tenantId, subscriptionId: checkout.subscriptionId, billingPeriodId: checkout.billingPeriodId,
      provider: checkout.provider, settlementType: 'product_contract_refund', providerPaymentId,
      amountExpectedMinor: checkout.amountExpectedMinor, currencyExpected: checkout.currency,
      amountPaidMinor: 0n, currencyPaid: checkout.currency, status: 'applied', rawReference: reference,
      occurredAt: now, verifiedAt: now, appliedAt: now,
    }).onConflictDoNothing().returning({ id: billingSettlements.id });
    if (!recorded) {
      const [previous] = await tx.select({ id: billingSettlements.id }).from(billingSettlements).where(and(
        eq(billingSettlements.provider, checkout.provider), eq(billingSettlements.providerPaymentId, providerPaymentId),
        eq(billingSettlements.settlementType, 'product_contract_refund'), eq(billingSettlements.rawReference, reference),
      ));
      if (!previous) throw new Error('Refund payment identity is already attached to another checkout.');
    }
    await tx.update(billingCheckouts).set({ status: 'refunded', updatedAt: now }).where(eq(billingCheckouts.id, checkoutId));
    await tx.update(productContracts).set({ status: 'suspended', closedAt: now, closedBy: 'nowpayments:refund' })
      .where(and(eq(productContracts.id, target.contractId), inArray(productContracts.status, ['accepted', 'active'])));
    return recorded ? 'applied' : 'duplicate';
  });
}
