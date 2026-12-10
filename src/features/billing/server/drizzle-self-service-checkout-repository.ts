import { addMonths } from 'date-fns';
import { and, desc, eq, isNull, ne } from 'drizzle-orm';

import { db } from '@/shared/db';
import {
  billingCheckouts,
  billingPeriods,
  billingPlans,
  billingPlanVersions,
  billingSubscriptions,
  tenants,
} from '@/shared/db/schema';

import { calculateSelfServiceTermQuote } from './active-catalog';
import type { SelfServiceCheckoutRepository } from './self-service-checkout';
import { getSelfServiceBillingPlanFamily, isSelfServiceBillingPlanKey } from '../catalog/self-service-plans';

export const drizzleSelfServiceCheckoutRepository: SelfServiceCheckoutRepository = {
  async prepareCheckout(input) {
    return db.transaction(async (tx) => {
      // Serialize the decision to create a subscription for this workspace.
      await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, input.tenantId)).for('update');
      const currentSubscriptions = await tx
        .select({
          id: billingSubscriptions.id,
          planKey: billingPlans.key,
          status: billingSubscriptions.status,
        })
        .from(billingSubscriptions)
        .innerJoin(billingPlanVersions, eq(billingPlanVersions.id, billingSubscriptions.planVersionId))
        .innerJoin(billingPlans, eq(billingPlans.id, billingPlanVersions.planId))
        .where(
          and(
            eq(billingSubscriptions.tenantId, input.tenantId),
            ne(billingSubscriptions.status, 'cancelled'),
          ),
        );

      const requestedFamily = getSelfServiceBillingPlanFamily(input.planKey);
      const conflictingSubscription = currentSubscriptions.find((subscription) => {
        if (!isSelfServiceBillingPlanKey(subscription.planKey)) return false;
        return getSelfServiceBillingPlanFamily(subscription.planKey) === requestedFamily;
      });

      if (conflictingSubscription) {
        if (conflictingSubscription.status === 'pending_payment' && conflictingSubscription.planKey === input.planKey) {
          const [pending] = await tx.select({
            checkoutId: billingCheckouts.id,
            subscriptionId: billingSubscriptions.id,
            billingPeriodId: billingPeriods.id,
            amountExpectedMinor: billingCheckouts.amountExpectedMinor,
            currency: billingCheckouts.currency,
            checkoutUrl: billingCheckouts.checkoutUrl,
            expiresAt: billingCheckouts.expiresAt,
            providerCurrency: billingCheckouts.providerCurrency,
            providerPayCurrency: billingCheckouts.providerPayCurrency,
            periodStart: billingPeriods.periodStart,
            periodEnd: billingPeriods.periodEnd,
          }).from(billingCheckouts)
            .innerJoin(billingSubscriptions, eq(billingSubscriptions.id, billingCheckouts.subscriptionId))
            .innerJoin(billingPeriods, eq(billingPeriods.id, billingCheckouts.billingPeriodId))
            .where(and(
              eq(billingCheckouts.tenantId, input.tenantId),
              eq(billingCheckouts.subscriptionId, conflictingSubscription.id),
              eq(billingCheckouts.provider, input.provider),
              eq(billingCheckouts.status, 'redirected'),
            )).orderBy(desc(billingCheckouts.createdAt)).limit(1);
          const months = calculateSelfServiceTermQuote(100n, input.termKey).term.months;
          if (pending?.checkoutUrl && (!pending.expiresAt || pending.expiresAt > input.now)
            && (input.provider !== 'flutterwave' || pending.providerCurrency === (input.collectionCurrency ?? 'USD'))
            && (input.provider !== 'nowpayments' || (pending.providerPayCurrency ?? '') === (input.payCurrency ?? '').toUpperCase())
            && addMonths(pending.periodStart, months).getTime() === pending.periodEnd.getTime()) {
            return { ...pending, tenantId: input.tenantId, resumeUrl: pending.checkoutUrl };
          }
        }
        if (conflictingSubscription.status === 'pending_payment') {
          throw new Error('A previous checkout is still pending. Return to that checkout or contact Mkety support before starting a different payment.');
        }
        throw new Error(
          requestedFamily === 'mail'
            ? 'This workspace already has a current Mkety Mail subscription.'
            : 'This workspace already has a current Mkety Platform subscription.',
        );
      }

      const [activeVersion] = await tx
        .select({
          id: billingPlanVersions.id,
          amountMinor: billingPlanVersions.amountMinor,
          currency: billingPlanVersions.currency,
          billingInterval: billingPlanVersions.billingInterval,
        })
        .from(billingPlanVersions)
        .innerJoin(billingPlans, eq(billingPlans.id, billingPlanVersions.planId))
        .where(
          and(
            eq(billingPlans.key, input.planKey),
            eq(billingPlans.status, 'active'),
            eq(billingPlanVersions.isPublic, true),
            isNull(billingPlanVersions.effectiveTo),
          ),
        )
        .orderBy(desc(billingPlanVersions.version))
        .limit(1);

      if (!activeVersion) {
        throw new Error('The selected Mkety billing plan is not configured.');
      }

      if (activeVersion.currency !== 'USD' || activeVersion.billingInterval !== 'monthly') {
        throw new Error('The selected Mkety billing plan is not compatible with self-service checkout.');
      }

      const quote = calculateSelfServiceTermQuote(activeVersion.amountMinor, input.termKey);
      const periodStart = input.now;
      const periodEnd = addMonths(periodStart, quote.term.months);

      const [subscription] = await tx
        .insert(billingSubscriptions)
        .values({
          tenantId: input.tenantId,
          planVersionId: activeVersion.id,
          status: 'pending_payment',
          renewalMode: 'invoice_required',
          autoRenew: true,
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          gatewayProvider: input.provider,
        })
        .returning({ id: billingSubscriptions.id });

      const [period] = await tx
        .insert(billingPeriods)
        .values({
          tenantId: input.tenantId,
          subscriptionId: subscription.id,
          periodStart,
          periodEnd,
          amountDueMinor: quote.amountMinor,
          currency: activeVersion.currency,
          collectionStatus: 'open',
          dueAt: input.now,
        })
        .returning({ id: billingPeriods.id });

      const [checkout] = await tx
        .insert(billingCheckouts)
        .values({
          tenantId: input.tenantId,
          subscriptionId: subscription.id,
          billingPeriodId: period.id,
          provider: input.provider,
          amountExpectedMinor: quote.amountMinor,
          currency: activeVersion.currency,
          status: 'created',
        })
        .returning({ id: billingCheckouts.id });

      return {
        checkoutId: checkout.id,
        tenantId: input.tenantId,
        subscriptionId: subscription.id,
        billingPeriodId: period.id,
        amountExpectedMinor: quote.amountMinor,
        currency: activeVersion.currency,
      };
    });
  },

  async markCheckoutReady(input) {
    await db
      .update(billingCheckouts)
      .set({
        providerCheckoutId: input.providerCheckoutId ?? null,
        checkoutUrl: input.checkoutUrl,
        providerAmountExpectedMinor: input.providerAmountExpectedMinor ?? null,
        providerCurrency: input.providerCurrency ?? null,
        providerPayCurrency: input.providerPayCurrency ?? null,
        expiresAt: input.expiresAt ?? null,
        status: 'redirected',
        updatedAt: input.updatedAt,
      })
      .where(eq(billingCheckouts.id, input.checkoutId));
  },

  async markCheckoutFailed(input) {
    await db.transaction(async (tx) => {
      await tx
        .update(billingCheckouts)
        .set({ status: 'failed', updatedAt: input.updatedAt })
        .where(eq(billingCheckouts.id, input.checkoutId));

      await tx
        .update(billingSubscriptions)
        .set({
          status: 'cancelled',
          cancelledAt: input.updatedAt,
          cancellationReason: 'checkout_provider_failure',
          updatedAt: input.updatedAt,
        })
        .where(eq(billingSubscriptions.id, input.subscriptionId));
    });
  },
};
