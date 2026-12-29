import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { aiRequests, productContracts, productContractUsage, productEngagements, sharedRuntimeControls } from '@/shared/db/schema';

/** Internal read-only accounting overview. No policy, admission lock or dispatch
 * dependency. Call only after Platform Control authorization. Totals are known
 * ledger amounts, not supplier bills; unclassifiable rows are counted separately.
 */
export async function readSharedCapabilityCostOverview(database: Pick<Database, 'select'>) {
  const metadata = aiRequests.providerCostMetadata;
  const reserved = sql`case when ${metadata}->>'reservedProviderCostUsdMicros' ~ '^[1-9][0-9]{0,18}$'
    then (${metadata}->>'reservedProviderCostUsdMicros')::numeric end`;
  const actual = sql`case when ${metadata}->>'providerCostUsdMicros' ~ '^(0|[1-9][0-9]{0,18})$'
    then (${metadata}->>'providerCostUsdMicros')::numeric end`;
  const workspaceHeld = sql`case when ${aiRequests.status} in ('admitting','authorized','reconciliation_required')
    and ${reserved} is not null and (${metadata}->>'providerCostUsdMicros' is null or ${actual} is not null)
    then greatest(${reserved}, ${actual}) end`;
  const workspaceSettled = sql`case when ${aiRequests.status} = 'completed' and ${reserved} is not null then ${actual} end`;
  const [workspace] = await database.select({
    settledUsdMicros: sql<string>`coalesce(sum(${workspaceSettled}), 0)::text`,
    heldUsdMicros: sql<string>`coalesce(sum(${workspaceHeld}), 0)::text`,
    reviewRows: sql<string>`count(*) filter (where ${aiRequests.status} not in ('released','admission_denied')
      and (${workspaceHeld}) is null and (${workspaceSettled}) is null)::text`,
    unresolvedRows: sql<string>`count(*) filter (where ${aiRequests.status} in ('admitting','authorized','reconciliation_required'))::text`,
  }).from(aiRequests).where(sql`${metadata}->>'meteringProduct' = 'ai-workspace'`);
  const reservedStudio = productContractUsage.reservedProviderCostUsdMicros;
  const actualStudio = productContractUsage.actualProviderCostUsdMicros;
  const studioHeld = sql`case when ${productContractUsage.status} = 'held' and ${reservedStudio} > 0
    and (${actualStudio} is null or ${actualStudio} >= 0) then greatest(${reservedStudio}, ${actualStudio}) end`;
  const studioSettled = sql`case when (${productContractUsage.status} = 'settled' OR (${productContractUsage.status} = 'released' AND ${actualStudio} > 0)) and ${reservedStudio} > 0
    and ${actualStudio} >= 0 then ${actualStudio} end`;
  const [studio] = await database.select({
    settledUsdMicros: sql<string>`coalesce(sum(${studioSettled}), 0)::text`,
    heldUsdMicros: sql<string>`coalesce(sum(${studioHeld}), 0)::text`,
    reviewRows: sql<string>`count(*) filter (where ${productContractUsage.status} <> 'released'
      and (${studioHeld}) is null and (${studioSettled}) is null)::text`,
    unresolvedRows: sql<string>`count(*) filter (where ${productContractUsage.status} = 'held')::text`,
  }).from(productContractUsage).where(sql`${productContractUsage.pricingSnapshot} is not null`);
  return { workspace, studio };
}

export function formatProviderUsdMicros(value: string) {
  const micros = BigInt(value);
  const dollars = micros / 1_000_000n;
  const remainder = (micros % 1_000_000n).toString().padStart(6, '0');
  return '$' + dollars.toString() + '.' + remainder;
}

type AlertPolicy = Pick<typeof sharedRuntimeControls.$inferSelect, 'tenantId' | 'product' | 'alertUsdMicros'>;

/** Ops dashboard evaluation ONLY. Cumulative, known ledger estimates + held
 * exposure, not a supplier invoice or a spending cap. Unclassifiable records
 * cannot imply that a scope is safely below its threshold. Grouped reads avoid
 * per-tenant queries; the list is bounded by the operator policy listing.
 */
export async function readScopedCostAlerts(database: Pick<Database, 'select'>, policies: readonly AlertPolicy[]) {
  const targets = policies.filter((policy) => policy.alertUsdMicros !== null && policy.alertUsdMicros > 0n);
  if (targets.length > 100) throw new Error('Too many scoped cost alerts.');
  const workspaceIds = targets.filter((policy) => policy.product === 'ai-workspace').map((policy) => policy.tenantId);
  const studioIds = targets.filter((policy) => policy.product === 'studio').map((policy) => policy.tenantId);
  const metadata = aiRequests.providerCostMetadata;
  const reserved = sql`case when ${metadata}->>'reservedProviderCostUsdMicros' ~ '^[1-9][0-9]{0,18}$'
    then (${metadata}->>'reservedProviderCostUsdMicros')::numeric end`;
  const actual = sql`case when ${metadata}->>'providerCostUsdMicros' ~ '^(0|[1-9][0-9]{0,18})$'
    then (${metadata}->>'providerCostUsdMicros')::numeric end`;
  const workspaceHeld = sql`case when ${aiRequests.status} in ('admitting','authorized','reconciliation_required')
    and ${reserved} is not null and (${metadata}->>'providerCostUsdMicros' is null or ${actual} is not null)
    then greatest(${reserved}, ${actual}) end`;
  const workspaceSettled = sql`case when ${aiRequests.status} = 'completed' and ${reserved} is not null then ${actual} end`;
  const studioHeld = sql`case when ${productContractUsage.status} = 'held' and ${productContractUsage.reservedProviderCostUsdMicros} > 0
    and (${productContractUsage.actualProviderCostUsdMicros} is null or ${productContractUsage.actualProviderCostUsdMicros} >= 0)
    then greatest(${productContractUsage.reservedProviderCostUsdMicros}, ${productContractUsage.actualProviderCostUsdMicros}) end`;
  const studioSettled = sql`case when (${productContractUsage.status} = 'settled' OR (${productContractUsage.status} = 'released' AND ${productContractUsage.actualProviderCostUsdMicros} > 0)) and ${productContractUsage.reservedProviderCostUsdMicros} > 0
    and ${productContractUsage.actualProviderCostUsdMicros} >= 0 then ${productContractUsage.actualProviderCostUsdMicros} end`;
  const [workspace, studio] = await Promise.all([
    workspaceIds.length ? database.select({
      tenantId: aiRequests.tenantId,
      settledUsdMicros: sql<string>`coalesce(sum(${workspaceSettled}), 0)::text`,
      heldUsdMicros: sql<string>`coalesce(sum(${workspaceHeld}), 0)::text`,
      reviewRows: sql<string>`count(*) filter (where ${aiRequests.status} not in ('released','admission_denied')
        and (${workspaceHeld}) is null and (${workspaceSettled}) is null)::text`,
    }).from(aiRequests).where(and(inArray(aiRequests.tenantId, workspaceIds),
      sql`${metadata}->>'meteringProduct' = 'ai-workspace'`)).groupBy(aiRequests.tenantId) : [],
    studioIds.length ? database.select({
      tenantId: productEngagements.tenantId,
      settledUsdMicros: sql<string>`coalesce(sum(${studioSettled}), 0)::text`,
      heldUsdMicros: sql<string>`coalesce(sum(${studioHeld}), 0)::text`,
      reviewRows: sql<string>`count(*) filter (where ${productContractUsage.status} <> 'released'
        and (${studioHeld}) is null and (${studioSettled}) is null)::text`,
    }).from(productContractUsage).innerJoin(productContracts, eq(productContracts.id, productContractUsage.contractId))
      .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
      .where(and(inArray(productEngagements.tenantId, studioIds), eq(productEngagements.productKey, 'studio'),
        sql`${productContractUsage.pricingSnapshot} is not null`)).groupBy(productEngagements.tenantId) : [],
  ]);
  return targets.map((policy) => {
    const row = (policy.product === 'studio' ? studio : workspace).find((cost) => cost.tenantId === policy.tenantId);
    const settledUsdMicros = row?.settledUsdMicros ?? '0';
    const heldUsdMicros = row?.heldUsdMicros ?? '0';
    const reviewRows = row?.reviewRows ?? '0';
    const knownExposure = BigInt(settledUsdMicros) + BigInt(heldUsdMicros);
    const status = knownExposure >= policy.alertUsdMicros! ? 'threshold-reached'
      : BigInt(reviewRows) > 0n ? 'review-required' : 'below-threshold';
    return { tenantId: policy.tenantId, product: policy.product, thresholdUsdMicros: policy.alertUsdMicros!.toString(),
      settledUsdMicros, heldUsdMicros, reviewRows, status };
  });
}
