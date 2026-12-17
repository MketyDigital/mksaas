import { and, eq, exists, gt, inArray, sql } from 'drizzle-orm';

import { releaseAiCredits } from '@/features/usage-credits/server/ai-reservation-service';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { runWithRequestDatabaseContext } from '@/shared/db/request-context';
import { aiBudgetReservations, aiCreditReservations, aiRequests, sharedJobs } from '@/shared/db/schema';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import { type JobProviderStatusLookup, sharedJobAttemptKey } from '@/shared/infrastructure/job-provider-status';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import {
  admitAiCommercialRequest,
  releaseAiCommercialRequest,
  settleAiCommercialRequest,
} from './commercial-admission';

import { assertEnterpriseAiManagedCostEnvelope } from './enterprise-cost-envelope';

const pendingAdmissionStatuses = ['admitting', 'authorized'];
const matchingJobAttempt = and(
  eq(sharedJobs.tenantId, aiRequests.tenantId),
  eq(sharedJobs.projectId, aiRequests.projectId),
  sql`${sharedJobs.state}->>'status' = 'reconcile'`,
  sql`${aiRequests.providerCostMetadata}->>'jobId' = ${sharedJobs.id}::text`,
  sql`${aiRequests.idempotencyKey} = 'shared-job:' || ${sharedJobs.id}::text || ':' || (${sharedJobs.state}->>'attempts')`,
);
const matchingReceiptLease = sql`${aiRequests.providerCostMetadata}->>'leaseToken' = ${sharedJobs.state}->>'token'`;
const terminalReceipt = sql`${aiRequests.providerCostMetadata}->>'providerOutcome' IN ('completed', 'failed')`;
const confirmedNonDispatch = sql`${aiRequests.providerCostMetadata}->'confirmedNonDispatch' = 'true'::jsonb`;
const didNotStart = sql`${aiRequests.providerCostMetadata}->'dispatchStarted' = 'false'::jsonb`;
const matchingCreditReservation = and(
  eq(aiCreditReservations.requestId, aiRequests.id),
  eq(aiCreditReservations.tenantId, aiRequests.tenantId),
  eq(aiCreditReservations.projectId, aiRequests.projectId),
  eq(aiCreditReservations.idempotencyKey, aiRequests.idempotencyKey),
);

async function lookupSharedJobReceipts(
  batchSize: number,
  lookups: ReadonlyMap<string, JobProviderStatusLookup>,
) {
  if (!lookups.size) return;
  const adapterKey = sql<string>`${sharedJobs.product} || ':' || ${sharedJobs.operation} || ':' || ${aiRequests.providerKey}`;
  const selected = await db
    .select({
      id: aiRequests.id,
      tenantId: sharedJobs.tenantId,
      projectId: sharedJobs.projectId,
      product: sharedJobs.product,
      operation: sharedJobs.operation,
      providerKey: aiRequests.providerKey,
      nativeModel: aiRequests.nativeModel,
      attemptKey: aiRequests.idempotencyKey,
      reservedCredits: aiRequests.reservedCredits,
      metadata: aiRequests.providerCostMetadata,
      adapterKey,
    })
    .from(aiRequests)
    .innerJoin(sharedJobs, and(matchingJobAttempt, matchingReceiptLease))
    .where(and(
      eq(aiRequests.status, 'reconciliation_required'),
      inArray(adapterKey, [...lookups.keys()]),
      sql`${aiRequests.providerCostMetadata}->'dispatchStarted' = 'true'::jsonb`,
      sql`${aiRequests.providerCostMetadata}->'confirmedNonDispatch' IS DISTINCT FROM 'true'::jsonb`,
      sql`${aiRequests.providerCostMetadata}->>'providerOutcome' IS NULL`,
    ))
    .orderBy(sql`${aiRequests.providerCostMetadata}->>'providerLookupAt' NULLS FIRST`, aiRequests.startedAt, aiRequests.id)
    .limit(batchSize);
  const deadline = AbortSignal.timeout(10_000);
  for (const { id, adapterKey, metadata, reservedCredits, providerKey, nativeModel, ...attempt } of selected) {
    if (deadline.aborted) break;
    const lookup = lookups.get(adapterKey);
    const { pricingVersion, reservedProviderCostUsdMicros } = metadata;
    if (!lookup || !providerKey || !nativeModel || typeof pricingVersion !== 'string' ||
      typeof reservedProviderCostUsdMicros !== 'string' || !/^\d{1,19}$/.test(reservedProviderCostUsdMicros) ||
      reservedCredits === null) continue;
    const pending = and(
      eq(aiRequests.id, id),
      eq(aiRequests.status, 'reconciliation_required'),
      sql`${aiRequests.providerCostMetadata}->>'providerOutcome' IS NULL`,
      sql`${aiRequests.providerCostMetadata}->'confirmedNonDispatch' IS DISTINCT FROM 'true'::jsonb`,
    );
    await db.update(aiRequests).set({
      providerCostMetadata: sql`${aiRequests.providerCostMetadata} || jsonb_build_object('providerLookupAt', clock_timestamp())`,
    }).where(pending);
    let receipt;
    try {
      receipt = await lookup({ ...attempt, providerKey, nativeModel, pricingVersion }, deadline);
    } catch {
      continue;
    }
    if (!receipt || (receipt.status !== 'completed' && receipt.status !== 'failed') ||
      typeof receipt.actualCredits !== 'bigint' || receipt.actualCredits < 0n ||
      typeof receipt.providerCostUsdMicros !== 'bigint' || receipt.providerCostUsdMicros < 0n) continue;
    const metadataUpdate = {
      providerOutcome: receipt.status,
      measuredCredits: receipt.actualCredits.toString(),
      providerCostUsdMicros: receipt.providerCostUsdMicros.toString(),
      settlementReady: receipt.actualCredits <= reservedCredits &&
        receipt.providerCostUsdMicros <= BigInt(reservedProviderCostUsdMicros),
    };
    await db.update(aiRequests).set({
      providerCostMetadata: sql`${aiRequests.providerCostMetadata} || ${JSON.stringify(metadataUpdate)}::jsonb`,
    }).where(pending);
  }
}

async function releaseUndispatchedJobs(batchSize: number) {
  const candidates = await db
    .select({
      id: aiRequests.id,
      tenantId: aiRequests.tenantId,
      idempotencyKey: aiRequests.idempotencyKey,
      creditId: aiCreditReservations.id,
      hasBudget: sql<boolean>`exists(select 1 from ${aiBudgetReservations}
        where ${aiBudgetReservations.tenantId} = ${aiRequests.tenantId}
        and ${aiBudgetReservations.idempotencyKey} = ${aiRequests.idempotencyKey})`,
    })
    .from(aiRequests)
    .innerJoin(sharedJobs, and(matchingJobAttempt, matchingReceiptLease))
    .leftJoin(aiCreditReservations, matchingCreditReservation)
    .where(and(
      eq(aiRequests.status, 'reconciliation_required'),
      sql`(${confirmedNonDispatch} OR ${didNotStart})`,
      sql`${aiRequests.providerCostMetadata}->>'providerOutcome' IS NULL`,
      sql`(${aiCreditReservations.id} IS NOT NULL OR NOT EXISTS (
        select 1 from ${aiCreditReservations}
        where ${aiCreditReservations.tenantId} = ${aiRequests.tenantId}
        and ${aiCreditReservations.idempotencyKey} = ${aiRequests.idempotencyKey}
      ))`,
      sql`NOT EXISTS (select 1 from ${aiBudgetReservations}
        where ${aiBudgetReservations.tenantId} = ${aiRequests.tenantId}
        and ${aiBudgetReservations.idempotencyKey} = ${aiRequests.idempotencyKey}
        and (${aiBudgetReservations.requestId} IS DISTINCT FROM ${aiRequests.id}
          or ${aiBudgetReservations.creditReservationId} IS DISTINCT FROM ${aiCreditReservations.id}))`,
    ))
    .orderBy(sql`${aiRequests.providerCostMetadata}->>'releaseRetryAt' NULLS FIRST`, aiRequests.startedAt, aiRequests.id)
    .limit(batchSize);
  for (const candidate of candidates) {
    const { id, tenantId, idempotencyKey, creditId, hasBudget } = candidate;
    const pending = and(eq(aiRequests.id, id), eq(aiRequests.status, 'reconciliation_required'));
    const [marked] = await db.update(aiRequests).set({
      providerCostMetadata: sql`${aiRequests.providerCostMetadata} || jsonb_build_object('releaseRetryAt', clock_timestamp())`,
    }).where(pending).returning({ id: aiRequests.id });
    if (!marked) continue;
    try {
      if (creditId && hasBudget) {
        await releaseAiCommercialRequest({
          admission: { tenantId, idempotencyKey, creditReservation: { id: creditId } },
          reason: 'shared_job_not_dispatched',
        });
      } else if (creditId) {
        await releaseAiCredits({ tenantId, reservationId: creditId, reason: 'shared_job_not_dispatched' });
      } else if (hasBudget) {
        continue;
      }
    } catch {
      continue;
    }
    await db.update(aiRequests).set({
      status: 'released',
      completedAt: new Date(),
      errorCode: null,
      providerCostMetadata: sql`${aiRequests.providerCostMetadata} || '{"confirmedNonDispatch":true}'::jsonb`,
    }).where(pending);
  }
}

async function replaySharedJobSettlements(batchSize: number) {
  const pending = await db.transaction(async (tx) => {
    const creditId = tx
      .select({ id: aiCreditReservations.id })
      .from(aiCreditReservations)
      .where(and(
        matchingCreditReservation,
        sql`${aiCreditReservations.id}::text = ${aiRequests.providerCostMetadata}->>'creditReservationId'`,
      ));
    const matchingJob = tx.select({ id: sharedJobs.id }).from(sharedJobs).where(and(matchingJobAttempt, matchingReceiptLease));
    const ready = await tx
      .select({
        id: aiRequests.id,
        tenantId: aiRequests.tenantId,
        idempotencyKey: aiRequests.idempotencyKey,
        metadata: aiRequests.providerCostMetadata,
      })
      .from(aiRequests)
      .where(and(
        eq(aiRequests.status, 'reconciliation_required'),
        terminalReceipt,
        sql`${aiRequests.providerCostMetadata}->'settlementReady' = 'true'::jsonb`,
        exists(creditId),
        exists(matchingJob),
      ))
      .orderBy(sql`${aiRequests.providerCostMetadata}->>'settlementRetryAt' NULLS FIRST`, aiRequests.startedAt, aiRequests.id)
      .limit(batchSize)
      .for('update', { skipLocked: true });
    if (ready.length) {
      await tx.update(aiRequests)
        .set({
          providerCostMetadata: sql`${aiRequests.providerCostMetadata} || jsonb_build_object('settlementRetryAt', clock_timestamp())`,
        })
        .where(inArray(aiRequests.id, ready.map(({ id }) => id)));
    }
    return ready;
  });

  for (const { id, tenantId, idempotencyKey, metadata } of pending) {
    if (
      typeof metadata.measuredCredits !== 'string' ||
      !/^\d{1,19}$/.test(metadata.measuredCredits) ||
      typeof metadata.creditReservationId !== 'string'
    ) continue;
    const actualCredits = BigInt(metadata.measuredCredits);
    try {
      // Both ledgers accept replay for the same amount after partial settlement.
      await settleAiCommercialRequest({
        admission: { tenantId, idempotencyKey, creditReservation: { id: metadata.creditReservationId } },
        actualCredits,
      });
    } catch {
      // Leave the receipt and holds available for a subsequent pass.
      continue;
    }
    await db.update(aiRequests)
      .set({ status: 'completed', settledCredits: actualCredits, completedAt: new Date(), errorCode: null })
      .where(and(eq(aiRequests.id, id), eq(aiRequests.status, 'reconciliation_required')));
  }
}

/** Runs from trusted maintenance code, using settled receipts when available. */
export function recoverSharedJobAccounting(
  policy: Parameters<typeof createPostgresJobDelivery>[1],
  batchSize = 20,
  lookups: ReadonlyMap<string, JobProviderStatusLookup> = new Map(),
) {
  return withRequestDatabase(async () => {
    const repository = createPostgresJobDelivery(db, policy);
    const expiredJobs = await repository.reconcileExpired(batchSize);
    const accountingRequests = await db.transaction(async (tx) => {
      const matchingJob = tx
        .select({ id: sharedJobs.id })
        .from(sharedJobs)
        .where(matchingJobAttempt);
      const candidates = await tx
        .select({ id: aiRequests.id })
        .from(aiRequests)
        .where(and(inArray(aiRequests.status, pendingAdmissionStatuses), exists(matchingJob)))
        .orderBy(aiRequests.startedAt, aiRequests.id)
        .limit(batchSize)
        .for('update', { skipLocked: true });

      if (!candidates.length) return 0;
      const marked = await tx
        .update(aiRequests)
        .set({ status: 'reconciliation_required', errorCode: 'shared_job_outcome_unknown' })
        .where(inArray(aiRequests.id, candidates.map(({ id }) => id)))
        .returning({ id: aiRequests.id });
      return marked.length;
    });
    await releaseUndispatchedJobs(batchSize);
    await lookupSharedJobReceipts(batchSize, lookups);
    await replaySharedJobSettlements(batchSize);
    const settled = await db
      .select({
        id: sharedJobs.id,
        tenantId: sharedJobs.tenantId,
        projectId: sharedJobs.projectId,
        product: sharedJobs.product,
        token: sql<string>`${sharedJobs.state}->>'token'`,
        outcome: sql<'completed' | 'failed'>`case when ${aiRequests.status} = 'released' then 'failed'
          else ${aiRequests.providerCostMetadata}->>'providerOutcome' end`,
      })
      .from(aiRequests)
      .innerJoin(sharedJobs, matchingJobAttempt)
      .where(
        and(
          matchingReceiptLease,
          sql`((${aiRequests.status} = 'completed' AND ${aiRequests.settledCredits} IS NOT NULL AND ${terminalReceipt})
            OR (${aiRequests.status} = 'released' AND ${confirmedNonDispatch}))`,
        ),
      )
      .orderBy(aiRequests.startedAt, aiRequests.id)
      .limit(batchSize);
    let finalizedJobs = 0;
    for (const { id, token, outcome, ...scope } of settled) {
      if (await repository.finalizeReconciledJob(scope, id, token, outcome)) finalizedJobs++;
    }
    return { expiredJobs, accountingRequests, finalizedJobs };
  });
}

type Reserve = Extract<JobHandlerRegistration, { reserve: unknown }>['reserve'];

type JobPrice = {
  reservedCredits: bigint;
  estimatedProviderCostUsdMicros: bigint;
  providerKey: string;
  nativeModel: string;
  pricingVersion: string;
};

/**
 * For managed jobs funded by an Enterprise AI envelope. Other products need
 * their own funding policy before using the shared consumer.
 */
export function createSharedJobCreditReservation(
  authorizeAndPrice: (...args: Parameters<Reserve>) => Promise<JobPrice | null>,
): Reserve {
  return async (job, inputs, signal) => {
    signal.throwIfAborted();
    const price = await authorizeAndPrice(job, inputs, signal);
    if (!price) return null;
    if (
      price.reservedCredits <= 0n ||
      typeof price.estimatedProviderCostUsdMicros !== 'bigint' ||
      price.estimatedProviderCostUsdMicros <= 0n ||
      !price.providerKey ||
      !price.nativeModel ||
      !price.pricingVersion
    ) {
      throw new Error('Shared job is missing approved pricing.');
    }

    const requestId = crypto.randomUUID();
    const idempotencyKey = sharedJobAttemptKey(job.id, job.state.attempts);
    const where = and(eq(aiRequests.id, requestId), eq(aiRequests.tenantId, job.tenantId));

    const expiresAt = await withRequestDatabase(() =>
      db.transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(sharedJobs)
          .where(
            and(
              eq(sharedJobs.id, job.id),
              eq(sharedJobs.tenantId, job.tenantId),
              eq(sharedJobs.projectId, job.projectId),
              eq(sharedJobs.product, job.product),
            ),
          )
          .for('update');
        if (
          !current ||
          current.state.status !== 'leased' ||
          current.state.token !== job.state.token ||
          current.state.attempts !== job.state.attempts ||
          current.operation !== job.operation
        ) {
          throw new Error('Shared job lease is no longer current.');
        }
        const [clock] = await tx
          .select({ now: sql<Date>`clock_timestamp()`.mapWith((value) => new Date(value)) })
          .from(sharedJobs)
          .where(eq(sharedJobs.id, job.id));
        const leaseEnd = current.state.expiresAt;
        if (leaseEnd <= clock.now.getTime() || leaseEnd - clock.now.getTime() > 600_000) {
          throw new Error('Shared job lease is outside the commercial reservation window.');
        }
        signal.throwIfAborted();
        const [created] = await tx
          .insert(aiRequests)
          .values({
            id: requestId,
            tenantId: job.tenantId,
            projectId: job.projectId,
            idempotencyKey,
            modelAlias: `shared-job:${job.operation}`,
            providerKey: price.providerKey,
            nativeModel: price.nativeModel,
            reservedCredits: price.reservedCredits,
            status: 'admitting',
            startedAt: clock.now,
            providerCostMetadata: {
              jobId: job.id, leaseToken: job.state.token, pricingVersion: price.pricingVersion, dispatchStarted: false,
            },
          })
          .onConflictDoNothing({ target: [aiRequests.tenantId, aiRequests.idempotencyKey] })
          .returning({ id: aiRequests.id });
        if (!created) throw new Error('Shared job attempt already has a commercial claim.');
        return new Date(leaseEnd);
      }),
    );

    const record = async (status: string, metadata: Record<string, unknown> = {}, actualCredits?: bigint) => {
      const [updated] = await db
        .update(aiRequests)
        .set({
          // Maintenance can mark the request while admission is still writing
          // reservation IDs. Keep the recovery state and merge the new metadata.
          status: pendingAdmissionStatuses.includes(status)
            ? sql`case when ${aiRequests.status} = 'reconciliation_required' then ${aiRequests.status} else ${status} end`
            : status,
          settledCredits: actualCredits,
          completedAt: status === 'completed' || status === 'released' ? new Date() : undefined,
          errorCode: status === 'completed' || status === 'released' ? null : undefined,
          providerCostMetadata: sql`${aiRequests.providerCostMetadata} || ${JSON.stringify(metadata)}::jsonb`,
        })
        .where(and(
          where,
          sql`${aiRequests.status} NOT IN ('completed', 'released')`,
          metadata.confirmedNonDispatch ? sql`${aiRequests.providerCostMetadata}->>'providerOutcome' IS NULL` : undefined,
          metadata.providerOutcome ? sql`(
            ${aiRequests.providerCostMetadata}->'settlementReady' IS DISTINCT FROM 'true'::jsonb
            OR (${aiRequests.providerCostMetadata}->>'providerOutcome' = ${metadata.providerOutcome}
            AND ${aiRequests.providerCostMetadata}->>'measuredCredits' = ${metadata.measuredCredits}
            AND ${aiRequests.providerCostMetadata}->>'providerCostUsdMicros' = ${metadata.providerCostUsdMicros ?? null})
          )` : undefined,
        ))
        .returning({ id: aiRequests.id });
      if (!updated) {
        const [existing] = await db.select({ status: aiRequests.status }).from(aiRequests).where(where);
        if (!existing || existing.status !== status) throw new Error('Shared job accounting record is unavailable.');
      }
    };
    const currentLease = and(
      eq(sharedJobs.id, job.id),
      sql`${sharedJobs.state}->>'status' = 'leased'`,
      sql`${sharedJobs.state}->>'token' = ${job.state.token}`,
      gt(sharedJobs.leaseUntil, sql`clock_timestamp()`),
    );
    const admission = await withRequestDatabase(() => db.transaction(async (tx) => {
      const [current] = await tx.select({ id: sharedJobs.id }).from(sharedJobs).where(currentLease).for('update');
      if (!current || signal.aborted) return null;
      return runWithRequestDatabaseContext(tx, async () => {
        try {
          const hold = await admitAiCommercialRequest({
            tenantId: job.tenantId,
            projectId: job.projectId,
            requestId,
            idempotencyKey,
            reservedCredits: price.reservedCredits,
            expiresAt,
          });
          await record('admitting', {
            creditReservationId: hold.creditReservation.id,
            budgetReservationIds: hold.budgetReservations.map(({ id }) => id),
          });
          try {
            const envelope = await assertEnterpriseAiManagedCostEnvelope({
              tenantId: job.tenantId,
              requestId,
              estimatedAdditionalCostUsdMicros: price.estimatedProviderCostUsdMicros,
            });
            if (!envelope.applicable) throw new Error('Shared job requires an active Enterprise provider cost envelope.');
          } catch {
            await record('reconciliation_required', { confirmedNonDispatch: true });
            await releaseAiCommercialRequest({ admission: hold, reason: 'shared_job_provider_cost_denied' });
            await record('released');
            // An admission denial and a successfully released hold are safe to retry.
            return null;
          }
          await record('authorized');
          return hold;
        } catch (error) {
          await record('reconciliation_required');
          throw error;
        }
      });
    }));

    if (!admission) return null;

    const hold: NonNullable<Awaited<ReturnType<Reserve>>> = {
      beginDispatch: (dispatchSignal) => withRequestDatabase(() => db.transaction(async (tx) => {
        const [current] = await tx.select({ id: sharedJobs.id }).from(sharedJobs).where(currentLease).for('update');
        if (!current || dispatchSignal.aborted) return false;
        const [marked] = await tx.update(aiRequests).set({
          providerCostMetadata: sql`${aiRequests.providerCostMetadata} || '{"dispatchStarted":true}'::jsonb`,
        }).where(and(where, eq(aiRequests.status, 'authorized'), didNotStart)).returning({ id: aiRequests.id });
        if (!marked) throw new Error('Shared job dispatch is already claimed or unavailable.');
        return true;
      })),
      settle: ({ status, actualCredits, providerCostUsdMicros }) =>
        withRequestDatabase(async () => {
          const validCost = typeof providerCostUsdMicros === 'bigint' && providerCostUsdMicros >= 0n;
          const settlementReady =
            validCost && providerCostUsdMicros <= price.estimatedProviderCostUsdMicros &&
            actualCredits >= 0n && actualCredits <= price.reservedCredits;
          await record('reconciliation_required', {
            providerOutcome: status,
            measuredCredits: actualCredits.toString(),
            ...(validCost ? { providerCostUsdMicros: providerCostUsdMicros.toString() } : {}),
            settlementReady,
          });
          if (!settlementReady) {
            throw new Error('Shared job measured credits or provider cost requires reconciliation.');
          }
          await settleAiCommercialRequest({ admission, actualCredits });
          await record('completed', {}, actualCredits);
        }),
      release: () =>
        withRequestDatabase(async () => {
          await record('reconciliation_required', { confirmedNonDispatch: true });
          await releaseAiCommercialRequest({ admission, reason: 'shared_job_not_dispatched' });
          await record('released');
        }),
      reconcile: () => withRequestDatabase(() => record('reconciliation_required')),
    };

    // Billing can outlast the worker lease. Only a still-current lease can
    // proceed, and a failed lease lookup leaves an auditable hold to reconcile.
    try {
      const current = await withRequestDatabase(async () => {
        const [row] = await db
          .select({ id: sharedJobs.id })
          .from(sharedJobs)
          .where(currentLease);
        return Boolean(row);
      });
      if (!current || signal.aborted) {
        await hold.release();
        return null;
      }
      return hold;
    } catch (error) {
      await hold.reconcile();
      throw error;
    }
  };
}
