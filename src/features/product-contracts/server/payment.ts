import { and, eq } from 'drizzle-orm';

import type { BillingGatewayAdapter } from '@/features/billing/gateways/types';
import type { Database } from '@/shared/db';
import { billingCheckouts, billingSubscriptions, productContracts, productEngagements } from '@/shared/db/schema';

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

/** Runs after the existing signed gateway settlement path applies the receipt. */
export async function allocateVerifiedContractPayment(database: Database, checkoutId: string, settlementId: string, now: Date) {
  const [target] = await database.select({ tenantId: productEngagements.tenantId, productKey: productEngagements.productKey,
    engagementId: productEngagements.id, contractId: productContracts.id,
  }).from(billingCheckouts)
    .innerJoin(billingSubscriptions, eq(billingSubscriptions.id, billingCheckouts.subscriptionId))
    .innerJoin(productContracts, eq(productContracts.planVersionId, billingSubscriptions.planVersionId))
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(eq(billingCheckouts.id, checkoutId), eq(billingCheckouts.purpose, 'product_contract_funding')));
  if (!target) throw new Error('Product contract payment target is unavailable.');
  const { contractId, ...scope } = target;
  return createProductContractService(database).recordFunding(scope, contractId, checkoutId, settlementId, now);
}
