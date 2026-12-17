import { sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { aiRequests, productContractUsage } from '@/shared/db/schema';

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
  const studioSettled = sql`case when ${productContractUsage.status} = 'settled' and ${reservedStudio} > 0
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
