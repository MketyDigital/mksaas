import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { createMketyPaymentReference } from '@/features/payments/reference';
import type { Database } from '@/shared/db';
import {
  billingCheckouts, billingPeriods, billingPlans, billingPlanVersions, billingSettlements, billingSubscriptions,
  privateArtifactRevisions, productContractFunding, productContracts, productContractUsage, productEngagements, sharedGpuSlots, sharedJobs, studioVideoPlans, tenants,
} from '@/shared/db/schema';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import {
  assertCapabilityReceiptIdentity,
  calculateCapabilityCharge,
  generatedArtifactEvidence,
  measuredFailedVideoProviderCost,
  normalizeCapabilityPrice,
  normalizeCapabilityReceipt,
} from './capability-accounting';
import { studioEconomicQuoteEligible } from './economic-admission';
import { isStudioGeneratedCapability, studioCapabilityRequestKey, studioGeneratedOutputKey, studioVideoQueueKey } from './studio-capability-keys';
import { internalProviderCostPolicy, normalizeProductTerms, productTerms } from './terms';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Product = typeof productEngagements.$inferSelect.productKey;
type StudioVideoAttempt = { jobId: string; projectId: string; token: string; attempts: number; planSha256: string };
export type ContractScope = { tenantId: string; productKey: Product; engagementId: string };

/** Call only from a trusted server boundary that resolved actor and tenant authorization. */
export function createProductContractService(database: Pick<Database, 'transaction'>) {
  async function lock(tx: Tx, scope: ContractScope) {
    const [engagement] = await tx.select().from(productEngagements).where(and(
      eq(productEngagements.id, scope.engagementId), eq(productEngagements.tenantId, scope.tenantId),
      eq(productEngagements.productKey, scope.productKey),
    )).for('update');
    if (!engagement) throw new Error('Contract engagement unavailable.');
    return engagement;
  }
  async function read(tx: Tx, scope: ContractScope, contractId: string) {
    await lock(tx, scope);
    const [contract] = await tx.select().from(productContracts).where(and(
      eq(productContracts.id, contractId), eq(productContracts.engagementId, scope.engagementId),
    ));
    if (!contract) throw new Error('Contract unavailable.');
    return contract;
  }
  async function funded(tx: Tx, contractId: string) {
    const [row] = await tx.select({ amount: sql<string>`coalesce(sum(${productContractFunding.amountMinor}), 0)::text` })
      .from(productContractFunding).innerJoin(billingCheckouts, eq(billingCheckouts.id, productContractFunding.checkoutId))
      .where(and(eq(productContractFunding.contractId, contractId), eq(billingCheckouts.status, 'completed')));
    return BigInt(row.amount);
  }
  async function assertAllowance(tx: Tx, contractId: string, terms: ReturnType<typeof productTerms.parse>, amount: bigint, excludeUsageId?: string) {
    const [usage] = await tx.select({ total: sql<string>`coalesce(sum(case when ${productContractUsage.status} = 'held'
      then ${productContractUsage.reservedMinor} else ${productContractUsage.actualMinor} end), 0)::text` })
      .from(productContractUsage).where(and(eq(productContractUsage.contractId, contractId),
        excludeUsageId ? ne(productContractUsage.id, excludeUsageId) : undefined));
    const next = BigInt(usage.total) + amount;
    const availableFunding = await funded(tx, contractId) - BigInt(terms.serviceFeeMinor);
    const serviceAllowance = terms.studioTrial ? BigInt(terms.spendingLimitMinor) : availableFunding * 100n / BigInt(terms.studioPromotionPercent ?? 100);
    if (next > BigInt(terms.spendingLimitMinor) || next > serviceAllowance) {
      throw new Error('Contract allowance exhausted.');
    }
    return availableFunding;
  }
  async function reserveOrCheck(scope: ContractScope, contractId: string, requestKey: string | null, capability: string, reservedMinor: bigint, now: Date, expectedRateVersion?: string, pricingSnapshot?: unknown, expectedTermsSha256?: string, attempt?: StudioVideoAttempt) {
    return database.transaction(async (tx) => {
      const row = await read(tx, scope, contractId);
      const terms = productTerms.parse(row.terms);
      if (row.status !== 'active' || row.startsAt > now || row.endsAt <= now || !terms.capabilities.includes(capability) ||
        (requestKey !== null && (!/^[a-zA-Z0-9:_-]{1,160}$/.test(requestKey) || requestKey.startsWith('reuse:'))) ||
        reservedMinor <= 0n) throw new Error('Contract work unavailable.');
      if (expectedTermsSha256 !== undefined && row.termsSha256 !== expectedTermsSha256) throw new Error('Contract terms changed.');
      if (expectedRateVersion !== undefined && terms.rateVersion !== expectedRateVersion) throw new Error('Contract rate version mismatch.');
      const pricing = pricingSnapshot === undefined ? null : normalizeCapabilityPrice(pricingSnapshot);
      if (pricing?.price.arithmetic === 'studio-video-output-v1' && capability !== 'video-generation') throw new Error('Studio output tariff is video-specific.');
      if (pricing && (scope.productKey !== 'studio' || pricing.price.rateVersion !== terms.rateVersion ||
          pricing.reserved !== reservedMinor)) throw new Error('Contract capability price mismatch.');
      // Lock the job after the engagement. Promotion of an undispatched
      // queue hold is itself the durable attempt fence; duplicate delivery
      // cannot create a second provider-dispatch permission.
      let queueHold: typeof productContractUsage.$inferSelect | undefined;
      if (attempt) {
        if (scope.productKey !== 'studio' || capability !== 'video-generation' || !pricing ||
            pricing.price.projectId !== attempt.projectId ||
            requestKey !== studioCapabilityRequestKey(attempt.projectId, 'video:' + attempt.jobId + ':' + attempt.attempts)) {
          throw new Error('Studio video attempt unavailable.');
        }
        const [job] = await tx.select().from(sharedJobs).where(and(eq(sharedJobs.id, attempt.jobId),
          eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-video-v1'),
          eq(sharedJobs.tenantId, scope.tenantId), eq(sharedJobs.projectId, attempt.projectId),
          gt(sharedJobs.leaseUntil, sql`clock_timestamp()`))).for('update');
        if (!job || job.state.status !== 'leased' || job.state.token !== attempt.token ||
            job.state.attempts !== attempt.attempts) throw new Error('Studio video lease unavailable.');
        const [stored] = await tx.select().from(studioVideoPlans).where(and(eq(studioVideoPlans.jobId, job.id),
          eq(studioVideoPlans.contractId, contractId), eq(studioVideoPlans.planSha256, attempt.planSha256)));
        const [slot] = await tx.select().from(sharedGpuSlots).where(and(eq(sharedGpuSlots.jobId, job.id),
          eq(sharedGpuSlots.leaseToken, attempt.token), eq(sharedGpuSlots.accelerator, 'a100')));
        if (!stored || !slot) throw new Error('Studio video attempt unavailable.');
        [queueHold] = await tx.select().from(productContractUsage).where(and(
          eq(productContractUsage.contractId, contractId), eq(productContractUsage.requestKey, studioVideoQueueKey(job.id))));
        if (queueHold && (queueHold.status !== 'held' || queueHold.providerReceipt !== null ||
            queueHold.actualMinor !== null || queueHold.actualProviderCostUsdMicros !== null ||
            queueHold.capability !== capability || queueHold.reservedMinor !== reservedMinor ||
            queueHold.reservedProviderCostUsdMicros !== pricing.providerReserved ||
            JSON.stringify(normalizeCapabilityPrice(queueHold.pricingSnapshot).price) !== JSON.stringify(pricing.price))) {
          throw new Error('Studio video queue reservation conflict.');
        }
      }
      if (requestKey !== null) {
        const [existing] = await tx.select().from(productContractUsage).where(and(
          eq(productContractUsage.contractId, contractId), eq(productContractUsage.requestKey, requestKey),
        ));
        if (existing) {
          if (existing.reservedMinor !== reservedMinor || existing.capability !== capability ||
              (existing.pricingSnapshot === null) !== (pricing === null) ||
              (pricing && JSON.stringify(normalizeCapabilityPrice(existing.pricingSnapshot).price) !== JSON.stringify(pricing.price))) {
            throw new Error('Reservation conflict.');
          }
          return { created: false, rateVersion: terms.rateVersion };
        }
      }
      if (terms.studioTrial) {
        if (scope.productKey !== 'studio' || process.env.MKETY_STUDIO_TRIALS_ENABLED !== 'true' || capability !== 'video-generation' || !pricing || pricing.price.provider !== 'ltx-self-hosted') throw new Error('Studio trial work unavailable.');
        const [attempts] = await tx.select({ count: sql<string>`count(*)::text` }).from(productContractUsage).where(and(eq(productContractUsage.contractId, contractId),
            queueHold ? ne(productContractUsage.id, queueHold.id) : undefined));
        if (BigInt(attempts.count) >= BigInt(terms.studioTrial.maxAttempts)) throw new Error('Studio trial attempts exhausted.');
      }
      if (scope.productKey === 'studio' && !studioEconomicQuoteEligible({
        currency: terms.currency, trial: Boolean(terms.studioTrial), paymentPercent: terms.studioPromotionPercent ?? 100,
        capability, quote: pricing, requireFullCost: process.env.MKETY_STUDIO_FULL_COST_REQUIRED === 'true',
      })) throw new Error('Studio production quote requires review.');
      const availableFunding = await assertAllowance(tx, contractId, terms, reservedMinor, queueHold?.id);
      if (pricing) {
        const policy = internalProviderCostPolicy.safeParse(row.internalCostPolicy);
        if (terms.currency !== 'USD' || !policy.success || policy.data.termsSha256 !== row.termsSha256 || pricing.providerReserved === null) {
          throw new Error('Approved provider cost envelope is unavailable.');
        }
        // The engagement lock held by read() serializes both allowance and cost claims.
        const [cost] = await tx.select({
          spent: sql<string>`coalesce(sum(case when ${productContractUsage.status} = 'held'
            then ${productContractUsage.reservedProviderCostUsdMicros} else ${productContractUsage.actualProviderCostUsdMicros} end), 0)::text`,
          unresolved: sql<string>`count(*) filter (where ${productContractUsage.pricingSnapshot} is not null
            and ${productContractUsage.status} <> 'released' and
            (${productContractUsage.reservedProviderCostUsdMicros} is null or
              (${productContractUsage.status} = 'settled' and ${productContractUsage.actualProviderCostUsdMicros} is null)))::text`,
        }).from(productContractUsage).where(and(eq(productContractUsage.contractId, contractId),
          queueHold ? ne(productContractUsage.id, queueHold.id) : undefined));
        const nextCost = BigInt(cost.spent) + pricing.providerReserved;
        if (BigInt(cost.unresolved) > 0n || nextCost > BigInt(policy.data.limitUsdMicros) ||
            (!terms.studioTrial && nextCost > availableFunding * 10_000n)) throw new Error('Studio provider cost envelope exhausted or requires review.');
      }
      if (queueHold && requestKey !== null) {
        await tx.update(productContractUsage).set({ requestKey }).where(eq(productContractUsage.id, queueHold.id));
      } else if (requestKey !== null) await tx.insert(productContractUsage).values({
        contractId, requestKey, capability, reservedMinor, pricingSnapshot: pricing?.price ?? null,
        reservedProviderCostUsdMicros: pricing?.providerReserved ?? null,
      });
      return { created: true, rateVersion: terms.rateVersion };
    });
  }
  return {
    async openEngagement(tenantId: string, productKey: Product, engagementKey: string): Promise<ContractScope> {
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(engagementKey)) throw new Error('Invalid engagement key.');
      return database.transaction(async (tx) => {
        const identity = and(eq(productEngagements.tenantId, tenantId), eq(productEngagements.productKey, productKey),
          eq(productEngagements.engagementKey, engagementKey));
        await tx.insert(productEngagements).values({ tenantId, productKey, engagementKey }).onConflictDoNothing({
          target: [productEngagements.tenantId, productEngagements.productKey, productEngagements.engagementKey],
        });
        const [row] = await tx.select({ id: productEngagements.id }).from(productEngagements).where(identity);
        return { tenantId, productKey, engagementId: row.id };
      });
    },
    async draft(scope: ContractScope, actor: string, input: unknown) {
      const { terms, hash } = normalizeProductTerms(input);
      if (scope.productKey !== 'studio' && (terms.studioUploads || terms.studioTrial || terms.studioPromotionPercent !== undefined)) throw new Error('Studio allowance is product-specific.');
      if (terms.studioTrial && process.env.MKETY_STUDIO_TRIALS_ENABLED !== 'true') throw new Error('Studio trial unavailable.');
      return database.transaction(async (tx) => {
        const engagement = await lock(tx, scope);
        let planId = engagement.billingPlanId;
        if (!planId) {
          const [plan] = await tx.insert(billingPlans).values({ key: `product-${scope.productKey}-${engagement.id}`, name: `${scope.productKey} agreement` }).returning();
          planId = plan.id;
          await tx.update(productEngagements).set({ billingPlanId: planId }).where(eq(productEngagements.id, engagement.id));
        }
        const [latest] = await tx.select({ version: billingPlanVersions.version }).from(billingPlanVersions)
          .where(eq(billingPlanVersions.planId, planId)).orderBy(desc(billingPlanVersions.version)).limit(1);
        const version = (latest?.version ?? 0) + 1;
        const startsAt = new Date(terms.startsAt);
        const endsAt = new Date(terms.endsAt);
        const [plan] = await tx.insert(billingPlanVersions).values({ planId, version, amountMinor: BigInt(terms.commitmentMinor),
          currency: terms.currency, billingInterval: terms.engagementType === 'recurring_access' ? 'monthly' : 'fixed_project',
          isPublic: false, effectiveFrom: startsAt, effectiveTo: endsAt, metadataReference: hash }).returning();
        const [draft] = await tx.insert(productContracts).values({ engagementId: engagement.id, version, planVersionId: plan.id,
          terms, termsSha256: hash, startsAt, endsAt, createdBy: actor }).returning();
        return draft;
      });
    },
    /** Ops-only, one approval per immutable agreement version. No automatic
     * migration of historical customer terms into an approved internal ceiling. */
    approveProviderCostPolicy(scope: ContractScope, contractId: string, actor: string, limitUsdMicros: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const terms = productTerms.parse(row.terms);
        const policy = internalProviderCostPolicy.parse({
          limitUsdMicros, approvedBy: actor, approvedAt: now.toISOString(), termsSha256: row.termsSha256,
        });
        if (scope.productKey !== 'studio' || terms.currency !== 'USD' ||
            !['draft', 'offered', 'accepted', 'active'].includes(row.status) || row.endsAt <= now ||
            BigInt(policy.limitUsdMicros) > (terms.studioTrial ? BigInt(terms.spendingLimitMinor) : BigInt(terms.commitmentMinor) - BigInt(terms.serviceFeeMinor)) * 10_000n) {
          throw new Error('Provider cost policy unavailable.');
        }
        if (row.internalCostPolicy !== null) {
          const previous = internalProviderCostPolicy.parse(row.internalCostPolicy);
          if (previous.termsSha256 !== row.termsSha256 || previous.limitUsdMicros !== policy.limitUsdMicros) {
            throw new Error('Provider cost policy already approved; review a new agreement version.');
          }
          return;
        }
        await tx.update(productContracts).set({ internalCostPolicy: policy }).where(eq(productContracts.id, row.id));
      });
    },
    offer(scope: ContractScope, contractId: string, actor: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        if (row.status !== 'draft' || row.endsAt <= now || productTerms.parse(row.terms).providerCostLimitUsdMicros !== undefined) throw new Error('Draft is unavailable; issue clean customer terms.');
        const [newer] = await tx.select({ id: productContracts.id }).from(productContracts).where(and(
          eq(productContracts.engagementId, scope.engagementId), sql`${productContracts.version} > ${row.version}`,
          inArray(productContracts.status, ['offered', 'accepted', 'active', 'suspended']),
        )).limit(1);
        if (newer) throw new Error('A newer offer exists.');
        await tx.update(productContracts).set({ status: 'superseded', closedBy: actor, closedAt: now }).where(and(
          eq(productContracts.engagementId, scope.engagementId), inArray(productContracts.status, ['offered', 'accepted']),
        ));
        await tx.update(productContracts).set({ status: 'offered' }).where(eq(productContracts.id, row.id));
      });
    },
    respond(scope: ContractScope, contractId: string, subject: string, hash: string, accept: boolean, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const terms = productTerms.parse(row.terms);
        if (row.status !== 'offered' || row.endsAt <= now || row.termsSha256 !== hash || terms.signatorySubject !== subject ||
            (accept && terms.providerCostLimitUsdMicros !== undefined)) {
          throw new Error('Offer, version or signatory is unavailable.');
        }
        await tx.update(productContracts).set(accept ? { status: 'accepted', acceptedBy: subject, acceptedAt: now }
          : { status: 'rejected', closedBy: subject, closedAt: now }).where(eq(productContracts.id, row.id));
      });
    },
    prepareCheckout(scope: ContractScope, contractId: string, provider: string, amountMinor: bigint, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const terms = productTerms.parse(row.terms);
        const remaining = BigInt(terms.commitmentMinor) - await funded(tx, row.id);
        if (!['accepted', 'active'].includes(row.status) || !row.acceptedAt || row.endsAt <= now ||
          (provider === 'nowpayments' && terms.currency !== 'USD') ||
          amountMinor <= 0n || amountMinor > remaining ||
          (terms.fundingMode === 'full_period' && amountMinor !== remaining)) {
          throw new Error('Contract checkout is unavailable.');
        }
        const [pending] = await tx.select({ id: billingCheckouts.id }).from(billingCheckouts)
          .innerJoin(billingSubscriptions, eq(billingSubscriptions.id, billingCheckouts.subscriptionId))
          .leftJoin(productContractFunding, eq(productContractFunding.checkoutId, billingCheckouts.id))
          .where(and(eq(billingSubscriptions.planVersionId, row.planVersionId), eq(billingCheckouts.purpose, 'product_contract_funding'),
            or(
              and(eq(billingCheckouts.status, 'completed'), isNull(productContractFunding.checkoutId)),
              and(inArray(billingCheckouts.status, ['created', 'redirected', 'awaiting_confirmation']),
                or(isNull(billingCheckouts.expiresAt), gt(billingCheckouts.expiresAt, now))),
            ))).limit(1);
        if (pending) throw new Error('A contract checkout is already pending.');
        const [subscription] = await tx.insert(billingSubscriptions).values({ tenantId: scope.tenantId,
          planVersionId: row.planVersionId, status: 'pending_payment', gatewayProvider: provider }).returning();
        const [period] = await tx.insert(billingPeriods).values({ tenantId: scope.tenantId, subscriptionId: subscription.id,
          periodStart: row.startsAt, periodEnd: row.endsAt, dueAt: now, amountDueMinor: amountMinor, currency: terms.currency }).returning();
        const [checkout] = await tx.insert(billingCheckouts).values({ tenantId: scope.tenantId, subscriptionId: subscription.id,
          billingPeriodId: period.id, provider, purpose: 'product_contract_funding', amountExpectedMinor: amountMinor,
          currency: terms.currency, expiresAt: new Date(Math.min(row.endsAt.getTime(), now.getTime() + 30 * 60_000)) }).returning();
        return checkout;
      });
    },
    recordFunding(scope: ContractScope, contractId: string, checkoutId: string, settlementId: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const [existing] = await tx.select().from(productContractFunding).where(eq(productContractFunding.settlementId, settlementId));
        if (existing) {
          if (existing.contractId !== contractId || existing.checkoutId !== checkoutId) throw new Error('Settlement already allocated.');
          return 'duplicate';
        }
        if (!['accepted', 'active'].includes(row.status) || !row.acceptedAt || row.endsAt <= now) throw new Error('Contract cannot accept funding.');
        const terms = productTerms.parse(row.terms);
        const [receipt] = await tx.select({ amount: billingSettlements.amountPaidMinor }).from(billingSettlements)
          .innerJoin(billingCheckouts, and(eq(billingCheckouts.id, checkoutId),
            eq(billingCheckouts.billingPeriodId, billingSettlements.billingPeriodId),
            eq(billingCheckouts.subscriptionId, billingSettlements.subscriptionId), eq(billingCheckouts.provider, billingSettlements.provider)))
          .innerJoin(billingSubscriptions, eq(billingSubscriptions.id, billingCheckouts.subscriptionId))
          .innerJoin(billingPeriods, and(eq(billingPeriods.id, billingCheckouts.billingPeriodId), eq(billingPeriods.subscriptionId, billingSubscriptions.id)))
          .where(and(eq(billingSettlements.id, settlementId), eq(billingSettlements.tenantId, scope.tenantId),
            eq(billingCheckouts.tenantId, scope.tenantId), eq(billingSubscriptions.tenantId, scope.tenantId),
            eq(billingPeriods.tenantId, scope.tenantId), eq(billingSubscriptions.planVersionId, row.planVersionId),
            eq(billingPeriods.periodStart, row.startsAt), eq(billingPeriods.periodEnd, row.endsAt),
            eq(billingCheckouts.status, 'completed'), eq(billingCheckouts.purpose, 'product_contract_funding'), eq(billingSettlements.status, 'applied'), eq(billingSettlements.settlementType, 'payment'),
            eq(billingCheckouts.currency, terms.currency), eq(billingSettlements.currencyExpected, terms.currency),
            eq(billingSettlements.currencyPaid, terms.currency), eq(billingCheckouts.amountExpectedMinor, billingSettlements.amountExpectedMinor),
            eq(billingCheckouts.amountExpectedMinor, billingSettlements.amountPaidMinor),
            eq(billingSettlements.rawReference, createMketyPaymentReference('saas', checkoutId)),
            isNotNull(billingSettlements.verifiedAt), gte(billingSettlements.occurredAt, row.acceptedAt),
            lte(billingSettlements.occurredAt, billingCheckouts.expiresAt)));
        if (!receipt || receipt.amount <= 0n || await funded(tx, row.id) + receipt.amount > BigInt(terms.commitmentMinor)) {
          throw new Error('Verified contract payment unavailable.');
        }
        await tx.insert(productContractFunding).values({ settlementId, checkoutId, contractId, amountMinor: receipt.amount });
        return 'applied';
      });
    },
    provision(scope: ContractScope, contractId: string, actor: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const terms = productTerms.parse(row.terms);
        if (row.status !== 'accepted' || !row.acceptedAt || row.startsAt > now || row.endsAt <= now ||
          await funded(tx, row.id) < BigInt(terms.minimumFundingMinor)) throw new Error('Accepted funded contract required.');
        if (terms.studioTrial) {
          const policy = internalProviderCostPolicy.safeParse(row.internalCostPolicy);
          if (scope.productKey !== 'studio' || process.env.MKETY_STUDIO_TRIALS_ENABLED !== 'true' || !policy.success || policy.data.termsSha256 !== row.termsSha256) throw new Error('Approved Studio trial required.');
          // Serialize across all engagements of this tenant before granting a one-time trial.
          const [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, scope.tenantId)).for('update');
          if (!tenant) throw new Error('Trial tenant unavailable.');
          const [prior] = await tx.select({ id: productContracts.id }).from(productContracts)
            .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
            .where(and(eq(productEngagements.tenantId, scope.tenantId), eq(productEngagements.productKey, 'studio'),
              isNotNull(productContracts.provisionedAt), sql`${productContracts.terms} ? 'studioTrial'`)).limit(1);
          if (prior) throw new Error('Studio trial already used.');
        }
        await tx.update(productContracts).set({ status: 'superseded', closedBy: actor, closedAt: now }).where(and(
          eq(productContracts.engagementId, scope.engagementId), eq(productContracts.status, 'active'),
        ));
        await tx.update(productContracts).set({ status: 'active', provisionedAt: now, provisionedBy: actor }).where(eq(productContracts.id, row.id));
      });
    },
    suspend(scope: ContractScope, contractId: string, actor: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        if (row.status !== 'active') throw new Error('Active contract required.');
        await tx.update(productContracts).set({ status: 'suspended', closedBy: actor, closedAt: now }).where(eq(productContracts.id, row.id));
      });
    },
    access(scope: ContractScope, contractId: string, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        if (row.status !== 'active' || row.startsAt > now || row.endsAt <= now) return null;
        const terms = productTerms.parse(row.terms);
        return { productKey: scope.productKey, engagementId: scope.engagementId, capabilities: terms.capabilities,
          rateVersion: terms.rateVersion, endsAt: row.endsAt };
      });
    },
    reserve(scope: ContractScope, contractId: string, requestKey: string, capability: string, reservedMinor: bigint, now = new Date(), expectedRateVersion?: string, pricingSnapshot?: unknown) {
      return reserveOrCheck(scope, contractId, requestKey, capability, reservedMinor, now, expectedRateVersion, pricingSnapshot);
    },
    /** A queue-time affordability check, not a hold or dispatch permission.
     * Uses the same locked ledger rules without creating a usage row. */
    async checkStudioVideoQueueFunding(scope: ContractScope, contractId: string, termsSha256: string,
      reservedMinor: bigint, expectedRateVersion: string, pricingSnapshot: unknown, now = new Date()) {
      if (scope.productKey !== 'studio' || pricingSnapshot === undefined || !/^[a-f0-9]{64}$/.test(termsSha256)) {
        throw new Error('Studio video funding unavailable.');
      }
      await reserveOrCheck(scope, contractId, null, 'video-generation', reservedMinor, now, expectedRateVersion, pricingSnapshot, termsSha256);
    },
    /** Reserve only in the same transaction that publishes the immutable job. */
    reserveStudioVideoQueueFunding(scope: ContractScope, contractId: string, termsSha256: string,
      jobId: string, reservedMinor: bigint, expectedRateVersion: string, pricingSnapshot: unknown, now = new Date()) {
      if (scope.productKey !== 'studio' || pricingSnapshot === undefined || !/^[a-f0-9]{64}$/.test(termsSha256)) {
        throw new Error('Studio video funding unavailable.');
      }
      return reserveOrCheck(scope, contractId, studioVideoQueueKey(jobId), 'video-generation',
        reservedMinor, now, expectedRateVersion, pricingSnapshot, termsSha256);
    },
    reserveStudioVideoAttempt(scope: ContractScope, contractId: string, termsSha256: string,
      attempt: StudioVideoAttempt, reservedMinor: bigint, expectedRateVersion: string, pricingSnapshot: unknown, now = new Date()) {
      return reserveOrCheck(scope, contractId,
        studioCapabilityRequestKey(attempt.projectId, 'video:' + attempt.jobId + ':' + attempt.attempts),
        'video-generation', reservedMinor, now, expectedRateVersion, pricingSnapshot, termsSha256, attempt);
    },
    /** An unpromoted queue hold is a durable pre-dispatch fence. Only terminal
     * failed jobs or reconciled jobs with no recorded attempt may be released.
     * Active leases, queued jobs and promoted/ambiguous attempts stay held.
     * Enable the reconciled path only after all old workers have drained. */
    releaseStudioVideoQueueFunding(scope: ContractScope, contractId: string, jobId: string) {
      return database.transaction(async (tx) => {
        if (scope.productKey !== 'studio') throw new Error('Studio video funding unavailable.');
        await read(tx, scope, contractId);
        const [job] = await tx.select().from(sharedJobs).where(and(eq(sharedJobs.id, jobId),
          eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-video-v1'),
          eq(sharedJobs.tenantId, scope.tenantId))).for('update');
        if (!job || (job.state.status !== 'failed' && job.state.status !== 'reconcile')) return false;
        if (job.state.status === 'reconcile') {
          if (process.env.MKETY_STUDIO_VIDEO_QUEUE_RECOVERY_ENABLED !== 'true' ||
              !job.state.token || !Number.isInteger(job.state.attempts) ||
              job.state.attempts < 1 || job.state.attempts > 3) return false;
          // An earlier mixed-version worker might have created a separate
          // attempt row. Never infer non-dispatch from the queue key alone.
          const keys = Array.from({ length: job.state.attempts }, (_, index) =>
            studioCapabilityRequestKey(job.projectId, 'video:' + job.id + ':' + (index + 1)));
          const [attempt] = await tx.select({ id: productContractUsage.id }).from(productContractUsage)
            .where(and(eq(productContractUsage.contractId, contractId), inArray(productContractUsage.requestKey, keys))).limit(1);
          if (attempt) return false;
        }
        const [stored] = await tx.select({ jobId: studioVideoPlans.jobId }).from(studioVideoPlans)
          .where(and(eq(studioVideoPlans.jobId, jobId), eq(studioVideoPlans.contractId, contractId)));
        if (!stored) return false;
        const [released] = await tx.update(productContractUsage).set({ status: 'released',
          actualMinor: 0n, actualProviderCostUsdMicros: 0n }).where(and(
          eq(productContractUsage.contractId, contractId), eq(productContractUsage.requestKey, studioVideoQueueKey(jobId)),
          eq(productContractUsage.capability, 'video-generation'), eq(productContractUsage.status, 'held'),
          isNull(productContractUsage.providerReceipt), isNotNull(productContractUsage.pricingSnapshot),
          isNull(productContractUsage.actualMinor), isNull(productContractUsage.actualProviderCostUsdMicros)))
          .returning({ id: productContractUsage.id });
        if (!released) return false;
        if (job.state.status === 'reconcile') {
          // Both this recovery and dispatch promotion lock engagement then job.
          // No live lease can emerge from reconcile. Release the exact local
          // slot and job in the same transaction as the unpromoted hold.
          const jobs = createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 30_000 });
          const finalized = await jobs.finalizeReconciledJob({ product: 'studio', tenantId: job.tenantId, projectId: job.projectId },
            job.id, job.state.token!, 'failed');
          if (!finalized) throw new Error('Studio queue recovery conflict.');
        }
        return true;
      });
    },
    /** Server-only: the authenticated launcher lookup has verified the immutable
     * wire packet and a durable accepted-before-controller cancellation fence. */
    releaseStudioVideoNonDispatch(scope: ContractScope, contractId: string,
      input: { jobId: string; token: string; attempts: number; planSha256: string;
        attemptKey: string; requestSha256: string; pricingSnapshot: unknown; terminal?: {
          providerRequestId:string;imageDigest:string;allocatedSeconds:number;allocationTerminated:true;outcome:'no-delivery';provenanceRef:string;
        } }) {
      return database.transaction(async tx => {
        if (scope.productKey !== 'studio' || !/^[a-f0-9]{64}$/.test(input.requestSha256) ||
            !/^[a-f0-9]{64}$/.test(input.planSha256)) return false;
        await read(tx, scope, contractId);
        const [job] = await tx.select().from(sharedJobs).where(and(eq(sharedJobs.id,input.jobId),
          eq(sharedJobs.tenantId,scope.tenantId),eq(sharedJobs.product,'studio'),
          eq(sharedJobs.operation,'studio-video-v1'))).for('update');
        if (!job || job.state.status !== 'reconcile' || job.state.token !== input.token ||
            job.state.attempts !== input.attempts ||
            input.attemptKey !== studioCapabilityRequestKey(job.projectId,'video:'+job.id+':'+input.attempts)) return false;
        const [stored] = await tx.select().from(studioVideoPlans).where(and(eq(studioVideoPlans.jobId,job.id),
          eq(studioVideoPlans.contractId,contractId),eq(studioVideoPlans.planSha256,input.planSha256)));
        if (!stored) return false;
        const where = and(eq(productContractUsage.contractId,contractId),
          eq(productContractUsage.requestKey,input.attemptKey),eq(productContractUsage.capability,'video-generation'),
          eq(productContractUsage.status,'held'),isNull(productContractUsage.providerReceipt),
          isNull(productContractUsage.actualMinor),isNull(productContractUsage.actualProviderCostUsdMicros));
        const [hold] = await tx.select().from(productContractUsage).where(where);
        if (!hold || !hold.pricingSnapshot) return false;
        const priced = normalizeCapabilityPrice(input.pricingSnapshot);
        if (priced.reserved !== hold.reservedMinor || priced.providerReserved !== hold.reservedProviderCostUsdMicros ||
            JSON.stringify(priced.price) !== JSON.stringify(normalizeCapabilityPrice(hold.pricingSnapshot).price)) return false;
        const terminal=input.terminal;
        if(terminal&&(terminal.allocationTerminated!==true||terminal.outcome!=='no-delivery'||
          terminal.imageDigest!==priced.price.deployment||!( /^signed-terminal:[a-f0-9]{64}$/.test(terminal.provenanceRef) ||
          (/^signed-allocation:[a-f0-9]{64}$/.test(terminal.provenanceRef) && terminal.allocatedSeconds > Number(priced.price.meters.find(m=>m.meter==='allocated-gpu-seconds')?.maxQuantity ?? Infinity)))||
          !/^\/subscriptions\/[a-fA-F0-9-]{36}\/resourceGroups\/[A-Za-z0-9_.()-]{1,90}\/providers\/Microsoft\.App\/jobs\/[a-z0-9-]{1,32}\/executions\/[a-z0-9-]{1,80}$/.test(terminal.providerRequestId)))return false;
        const actualProviderCostUsdMicros=terminal?measuredFailedVideoProviderCost(priced.price,terminal.allocatedSeconds):0n;
        const [released] = await tx.update(productContractUsage).set({status:'released',actualMinor:0n,actualProviderCostUsdMicros,
          providerReceipt:{kind:terminal?'launcher-terminated-no-delivery-v1':'launcher-not-dispatched-v1',
            attemptKey:input.attemptKey,requestSha256:input.requestSha256,...(terminal?{terminal}:{})}})
          .where(where).returning({id:productContractUsage.id});
        if (!released) return false;
        const jobs = createPostgresJobDelivery(tx,{maxAttempts:3,leaseMs:600_000,retryDelayMs:30_000});
        if (!await jobs.finalizeReconciledJob({product:'studio',tenantId:job.tenantId,projectId:job.projectId},job.id,input.token,'failed')) {
          throw new Error('Studio non-dispatch recovery conflict.');
        }
        return true;
      });
    },
    /** Trusted service boundary. Call after verifying the private reused result and approved tariff. */
    chargeReusedService(scope: ContractScope, contractId: string, input: {
      requestKey: string; capability: string; rateVersion: string; resultFingerprint: string; amountMinor: bigint;
    }, now = new Date()) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const terms = productTerms.parse(row.terms);
        if (scope.productKey !== 'studio' || terms.studioTrial || row.status !== 'active' || row.startsAt > now || row.endsAt <= now ||
          !terms.capabilities.includes(input.capability) || terms.rateVersion !== input.rateVersion ||
          !/^reuse:[a-f0-9]{64}$/.test(input.requestKey) || !/^[a-f0-9]{64}$/.test(input.resultFingerprint) ||
          input.amountMinor <= 0n || input.amountMinor > 9_999_999_999_999_999n) throw new Error('Contract reuse service unavailable.');
        const evidence = { kind: 'reused-service', fingerprint: input.resultFingerprint, rateVersion: input.rateVersion };
        const [existing] = await tx.select().from(productContractUsage).where(and(
          eq(productContractUsage.contractId, contractId), eq(productContractUsage.requestKey, input.requestKey),
        ));
        if (existing) {
          const prior = existing.providerReceipt as Partial<typeof evidence> | null;
          if (existing.status !== 'settled' || existing.actualMinor !== input.amountMinor ||
            existing.capability !== input.capability || prior?.kind !== evidence.kind ||
            prior.fingerprint !== evidence.fingerprint || prior.rateVersion !== evidence.rateVersion) {
            throw new Error('Reuse service reservation conflict.');
          }
          return { charged: false };
        }
        await assertAllowance(tx, contractId, terms, input.amountMinor);
        await tx.insert(productContractUsage).values({
          contractId, requestKey: input.requestKey, capability: input.capability, status: 'settled',
          reservedMinor: input.amountMinor, actualMinor: input.amountMinor,
          providerReceipt: evidence,
        });
        return { charged: true };
      });
    },
    /** Save sanitized provider evidence before attempting settlement. A conflicting receipt cannot overwrite it. */
    recordCapabilityReceipt(scope: ContractScope, contractId: string, requestKey: string, value: unknown, artifactIds?: readonly string[]) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const where = and(eq(productContractUsage.contractId, row.id), eq(productContractUsage.requestKey, requestKey));
        const [hold] = await tx.select().from(productContractUsage).where(where);
        if (!hold || !hold.pricingSnapshot || hold.status === 'released') throw new Error('Capability hold unavailable.');
        const { price } = normalizeCapabilityPrice(hold.pricingSnapshot);
        const receipt = normalizeCapabilityReceipt(value);
        assertCapabilityReceiptIdentity(price, receipt);
        // Never trust a transport-supplied revision descriptor. Bind the
        // server-recorded ready artifact to the exact contract and operation.
        if ((hold.capability === 'video-generation') !== Boolean(receipt.videoReview)) throw new Error('Video review evidence unavailable.');
        if (receipt.outputArtifact) throw new Error('Capability output evidence must be resolved locally.');
        if (isStudioGeneratedCapability(hold.capability)) {
          if (scope.productKey !== 'studio' || artifactIds?.length !== 1) throw new Error('Generated capability output unavailable.');
          const outputKey = studioGeneratedOutputKey(row.id, requestKey);
          const [artifact] = await tx.select().from(privateArtifactRevisions).where(and(
            eq(privateArtifactRevisions.tenantId, scope.tenantId), eq(privateArtifactRevisions.projectId, price.projectId),
            eq(privateArtifactRevisions.product, 'studio'), eq(privateArtifactRevisions.artifactId, artifactIds[0]),
            eq(privateArtifactRevisions.idempotencyKey, outputKey), isNotNull(privateArtifactRevisions.readyAt),
          )).for('update');
          if (!artifact || (hold.capability === 'image' ? artifact.contentType !== 'image/png' :
            hold.capability === 'video-generation' ? artifact.contentType !== 'video/mp4' : !['audio/wav', 'audio/mpeg'].includes(artifact.contentType))) throw new Error('Generated capability output unavailable.');
          if (receipt.videoReview && (receipt.videoReview.outputSha256 !== artifact.sha256 ||
            (receipt.videoReview.fidelity && (receipt.videoReview.fidelity.outputSha256 !== artifact.sha256 || receipt.videoReview.fidelity.outputDurationMs !== receipt.videoReview.durationMs || receipt.videoReview.fidelity.reviewId !== receipt.videoReview.reviewId)))) throw new Error('Video review evidence mismatch.');
          receipt.outputArtifact = generatedArtifactEvidence.parse({
            artifactId: artifact.artifactId, revisionId: artifact.revisionId, sha256: artifact.sha256,
            byteLength: artifact.byteLength, contentType: artifact.contentType,
          });
        } else if (artifactIds?.length) throw new Error('Unexpected generated capability output.');
        // Canonicalize after attaching local evidence too: JSONB key order and
        // the insertion order of outputArtifact must not affect replay.
        const canonicalReceipt = normalizeCapabilityReceipt(receipt);
        if (hold.providerReceipt !== null) {
          if (JSON.stringify(normalizeCapabilityReceipt(hold.providerReceipt)) !== JSON.stringify(canonicalReceipt)) {
            throw new Error('Conflicting capability receipt requires review.');
          }
          return;
        }
        if (hold.status !== 'held') throw new Error('Capability hold unavailable.');
        await tx.update(productContractUsage).set({ providerReceipt: canonicalReceipt }).where(where);
      });
    },
    /** Trusted recovery entry point: no provider call and no current-rate lookup. */
    settleRecordedCapability(scope: ContractScope, contractId: string, requestKey: string) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const where = and(eq(productContractUsage.contractId, row.id), eq(productContractUsage.requestKey, requestKey));
        const [hold] = await tx.select().from(productContractUsage).where(where);
        if (!hold || !hold.pricingSnapshot || !hold.providerReceipt) throw new Error('Capability evidence unavailable.');
        const recorded = normalizeCapabilityReceipt(hold.providerReceipt);
        if (hold.capability === 'video-generation' && (!recorded.videoReview || !recorded.outputArtifact || recorded.videoReview.outputSha256 !== recorded.outputArtifact.sha256)) throw new Error('Video review evidence unavailable.');
        const { actual, reserved, providerReserved, providerActual } = calculateCapabilityCharge(hold.pricingSnapshot, recorded);
        if (reserved !== hold.reservedMinor || providerReserved !== hold.reservedProviderCostUsdMicros) throw new Error('Capability reservation mismatch.');
        if (hold.status === 'settled' && hold.actualMinor === actual && hold.actualProviderCostUsdMicros === providerActual) return;
        if (hold.status !== 'held') throw new Error('Capability hold requires review.');
        await tx.update(productContractUsage).set({ status: 'settled', actualMinor: actual, actualProviderCostUsdMicros: providerActual }).where(where);
      });
    },
    settleUsage(scope: ContractScope, contractId: string, requestKey: string,
      outcome: { status: 'measured'; actualMinor: bigint } | { status: 'not-dispatched' | 'unknown' }) {
      return database.transaction(async (tx) => {
        const row = await read(tx, scope, contractId);
        const where = and(eq(productContractUsage.contractId, row.id), eq(productContractUsage.requestKey, requestKey));
        const [hold] = await tx.select().from(productContractUsage).where(where);
        if (!hold) throw new Error('Contract reservation unavailable.');
        if (outcome.status === 'unknown') return;
        if (hold.pricingSnapshot !== null && (outcome.status === 'measured' || hold.providerReceipt !== null)) {
          throw new Error('Priced capability must settle from recorded evidence.');
        }
        const actualMinor = outcome.status === 'measured' ? outcome.actualMinor : 0n;
        const status = outcome.status === 'measured' ? 'settled' : 'released';
        if (hold.status === status && hold.actualMinor === actualMinor) return;
        if (hold.status !== 'held' || actualMinor < 0n || actualMinor > hold.reservedMinor) throw new Error('Contract usage requires review.');
        await tx.update(productContractUsage).set({ status, actualMinor, ...(status === 'released' && hold.reservedProviderCostUsdMicros !== null ? { actualProviderCostUsdMicros: 0n } : {}) }).where(where);
      });
    },
  };
}
