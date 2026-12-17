import { and, eq, sql } from 'drizzle-orm';

import { normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { runWithRequestDatabaseContext } from '@/shared/db/request-context';
import { aiCreditReservations, aiRequests } from '@/shared/db/schema';

import { settleAiCommercialRequest } from './commercial-admission';
import { measureWorkspaceCapability } from './workspace-capability-measurement';

const eligible = and(
  eq(aiRequests.status, 'reconciliation_required'),
  eq(aiRequests.modelAlias, 'workspace-capability'),
  sql`${aiRequests.providerCostMetadata}->>'meteringProduct' = 'ai-workspace'`,
  sql`${aiRequests.providerCostMetadata}->'receipt'->'usage'->>'status' = 'reported'`,
);

/** Replay local accounting from recorded evidence. This path has no provider access. */
export function recoverWorkspaceCapabilityAccounting(batchSize = 20) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) {
    throw new Error('Invalid Workspace billing recovery batch size.');
  }
  return withRequestDatabase(async () => {
    const candidates = await db.select({ id: aiRequests.id }).from(aiRequests).where(eligible)
      .orderBy(sql`${aiRequests.providerCostMetadata}->>'workspaceSettlementRetryAt' NULLS FIRST`, aiRequests.startedAt, aiRequests.id)
      .limit(batchSize);
    let settled = 0;
    let held = 0;
    for (const { id } of candidates) {
      const where = and(eq(aiRequests.id, id), eligible);
      try {
        const result = await db.transaction(async (tx) => {
          const [request] = await tx.select().from(aiRequests).where(where).for('update', { skipLocked: true });
          if (!request) return false;
          const metadata = request.providerCostMetadata;
          const { price, reserved, providerReserved } = normalizeCapabilityPrice(metadata.price);
          const receipt = normalizeCapabilityReceipt(metadata.receipt);
          if (!request.projectId || request.projectId !== price.projectId || request.providerKey !== price.provider ||
            request.nativeModel !== price.deployment || request.reservedCredits !== reserved ||
            providerReserved === null || providerReserved.toString() !== metadata.reservedProviderCostUsdMicros ||
            typeof metadata.inputBound !== 'string' || !/^[1-9][0-9]{0,15}$/.test(metadata.inputBound)) {
            throw new Error('Workspace recovery evidence does not match its original reservation.');
          }
          const [credit] = await tx.select({ id: aiCreditReservations.id }).from(aiCreditReservations).where(and(
            eq(aiCreditReservations.requestId, request.id), eq(aiCreditReservations.tenantId, request.tenantId),
            eq(aiCreditReservations.projectId, request.projectId), eq(aiCreditReservations.idempotencyKey, request.idempotencyKey),
            eq(aiCreditReservations.reservedCredits, reserved),
          ));
          if (!credit || credit.id !== metadata.creditReservationId) throw new Error('Workspace credit hold is unavailable.');
          const { inputTokens, cachedInputTokens, outputTokens, actualCredits, providerCostUsdMicros } =
            measureWorkspaceCapability(price, receipt, BigInt(metadata.inputBound));
          if ((metadata.actualCredits !== undefined && metadata.actualCredits !== actualCredits.toString()) ||
            (metadata.providerCostUsdMicros !== undefined && metadata.providerCostUsdMicros !== providerCostUsdMicros.toString())) {
            throw new Error('Workspace measured costs disagree with the stored receipt.');
          }
          await runWithRequestDatabaseContext(tx, () => settleAiCommercialRequest({
            admission: { tenantId: request.tenantId, idempotencyKey: request.idempotencyKey, creditReservation: credit },
            actualCredits,
          }));
          await tx.update(aiRequests).set({
            inputTokens, cachedInputTokens, outputTokens, status: 'completed', settledCredits: actualCredits,
            completedAt: new Date(), errorCode: null,
            providerCostMetadata: { ...metadata, actualCredits: actualCredits.toString(), providerCostUsdMicros: providerCostUsdMicros.toString() },
          }).where(where);
          return true;
        });
        if (result) settled++;
      } catch {
        const updated = await db.update(aiRequests).set({
          providerCostMetadata: sql`${aiRequests.providerCostMetadata} || jsonb_build_object('workspaceSettlementRetryAt', clock_timestamp())`,
        }).where(where).returning({ id: aiRequests.id });
        held += updated.length;
      }
    }
    return { workspaceSettled: settled, workspaceHeld: held };
  });
}
