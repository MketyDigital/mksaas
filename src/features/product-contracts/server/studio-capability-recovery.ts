import { and, eq, isNotNull, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { productContracts, productContractUsage, productEngagements } from '@/shared/db/schema';

import { createProductContractService } from './service';

/** Bounded replay of durable reported evidence only. No provider calls, current
 * pricing, redispatch, release of unknown holds or customer-facing data.
 */
export async function recoverStudioCapabilityAccounting(database: Database, batchSize = 20) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new Error('Invalid Studio recovery batch size.');
  const pending = and(eq(productContractUsage.status, 'held'), isNotNull(productContractUsage.pricingSnapshot),
    sql`${productContractUsage.providerReceipt}->'usage'->>'status' = 'reported'`);
  const candidates = await database.select({
    id: productContractUsage.id, contractId: productContractUsage.contractId, requestKey: productContractUsage.requestKey,
    engagementId: productEngagements.id, tenantId: productEngagements.tenantId,
  }).from(productContractUsage)
    .innerJoin(productContracts, eq(productContracts.id, productContractUsage.contractId))
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(pending, eq(productEngagements.productKey, 'studio')))
    .orderBy(sql`${productContractUsage.recoveryAttemptedAt} NULLS FIRST`, productContractUsage.id).limit(batchSize);
  const service = createProductContractService(database);
  let studioSettled = 0;
  let studioHeld = 0;
  for (const candidate of candidates) {
    const [claim] = await database.update(productContractUsage).set({ recoveryAttemptedAt: new Date() })
      .where(and(eq(productContractUsage.id, candidate.id), pending)).returning({ id: productContractUsage.id });
    if (!claim) continue;
    try {
      await service.settleRecordedCapability({ productKey: 'studio', tenantId: candidate.tenantId,
        engagementId: candidate.engagementId }, candidate.contractId, candidate.requestKey);
      studioSettled++;
    } catch {
      studioHeld++;
    }
  }
  return { studioSettled, studioHeld };
}
