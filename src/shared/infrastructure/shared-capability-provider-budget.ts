import { sql } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { aiRequests, productContractUsage } from '@/shared/db/schema';

type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** One explicitly approved cumulative USD-micro ceiling for the new managed
 * Workspace and Studio capability paths. No automatic daily reset or default.
 * All participating hosts must use the same policy and primary database.
 */
export function readSharedCapabilityProviderLimit(): bigint | null {
  const value = process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
  return value && /^[1-9][0-9]{0,15}$/.test(value) ? BigInt(value) : null;
}

/** Call inside the same transaction as the new durable claim, before insertion.
 * Settlement/release only reduce already reserved amounts; unresolved or
 * malformed evidence never creates more capacity. Customer-only reuse is not
 * provider consumption. Existing live-product ledgers are intentionally outside
 * this new capability gate, not evidence of account-wide spend.
 */
export async function assertSharedCapabilityProviderBudget(tx: Transaction, additional: bigint) {
  const limit = readSharedCapabilityProviderLimit();
  if (limit === null || additional <= 0n || additional > limit) {
    throw new Error('Shared capability provider budget unavailable.');
  }
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('mkety:shared-capability-provider-budget:v1'))`);

  const metadata = aiRequests.providerCostMetadata;
  const reserved = sql`case when ${metadata}->>'reservedProviderCostUsdMicros' ~ '^[1-9][0-9]{0,18}$'
    then (${metadata}->>'reservedProviderCostUsdMicros')::numeric end`;
  const actual = sql`case when ${metadata}->>'providerCostUsdMicros' ~ '^(0|[1-9][0-9]{0,18})$'
    then (${metadata}->>'providerCostUsdMicros')::numeric end`;
  const workspaceAmount = sql`case
    when ${aiRequests.status} in ('released','admission_denied') then 0
    when ${aiRequests.status} = 'completed' and ${reserved} is not null then ${actual}
    when ${aiRequests.status} in ('admitting','authorized','reconciliation_required')
      and ${reserved} is not null
      and (${metadata}->>'providerCostUsdMicros' is null or ${actual} is not null)
      then greatest(${reserved}, ${actual})
    else null end`;
  const [workspace] = await tx.select({
    total: sql<string>`coalesce(sum(${workspaceAmount}), 0)::text`,
    invalid: sql<string>`count(*) filter (where (${workspaceAmount}) is null)::text`,
  }).from(aiRequests).where(sql`${metadata}->>'meteringProduct' = 'ai-workspace'`);

  const held = productContractUsage.reservedProviderCostUsdMicros;
  const measured = productContractUsage.actualProviderCostUsdMicros;
  const studioAmount = sql`case
    when ${productContractUsage.status} = 'released' then 0
    when ${productContractUsage.status} = 'held' and ${held} > 0
      and (${measured} is null or ${measured} >= 0) then greatest(${held}, ${measured})
    when ${productContractUsage.status} = 'settled' and ${held} > 0 and ${measured} >= 0 then ${measured}
    else null end`;
  const [studio] = await tx.select({
    total: sql<string>`coalesce(sum(${studioAmount}), 0)::text`,
    invalid: sql<string>`count(*) filter (where (${studioAmount}) is null)::text`,
  }).from(productContractUsage).where(sql`${productContractUsage.pricingSnapshot} is not null`);

  if (BigInt(workspace.invalid) !== 0n || BigInt(studio.invalid) !== 0n ||
    BigInt(workspace.total) + BigInt(studio.total) + additional > limit) {
    throw new Error('Shared capability provider budget exhausted or requires review.');
  }
}
