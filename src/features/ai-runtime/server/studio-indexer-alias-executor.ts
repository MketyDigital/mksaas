import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements } from '@/shared/db/schema';
import { studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';

import { createStudioIndexerAliasStore } from './studio-indexer-alias-store';
import { studioMediaTariff } from './studio-media-runtime';

export const studioIndexerAliasExecutionTarget = z.strictObject({
  tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(), artifactId: z.uuid(),
  policyId: z.uuid(), capacityBytes: z.string().regex(/^[1-9][0-9]{0,12}$/),
}).refine(value => BigInt(value.capacityBytes) <= 1_000_000_000_000n);

type Storage = Parameters<typeof createStudioIndexerAliasStore>[0]['storage'];
type Writer = NonNullable<Parameters<typeof createStudioIndexerAliasStore>[0]['writer']>;
const unavailable = () => new Error('Studio Indexer alias execution unavailable.');

/** An operator-selected, single-source CPU task. The exact enabled tariff,
 * agreement and approved source are checked before reservation and throughout
 * execution. No Indexer submission, customer charge or repeat inference. */
export async function executeStudioIndexerAlias(input: {
  database: Database;
  target: unknown;
  storage: Storage;
  writer: Omit<Writer, 'capacityBytes'>;
  signal: AbortSignal;
}) {
  if (process.env.MKETY_STUDIO_INDEXER_ALIAS_EXECUTOR_ENABLED !== 'true' || !studioManagedAnalysisEnabled()) throw unavailable();
  const target = studioIndexerAliasExecutionTarget.parse(input.target);
  const { database, signal } = input;
  signal.throwIfAborted();
  const selected = await studioMediaTariff(database, target, 'video-index');
  if (!selected || selected.row.id !== target.policyId || selected.policy.kind !== 'video-index') throw unavailable();
  const policy = JSON.stringify(selected.policy);
  async function authorizeCurrentScope(scope: { tenantId: string; projectId: string; contractId: string }, stop: AbortSignal) {
    stop.throwIfAborted();
    if (scope.tenantId !== target.tenantId || scope.projectId !== target.projectId || scope.contractId !== target.contractId) throw unavailable();
    const current = await studioMediaTariff(database, scope, 'video-index');
    if (!current || current.row.id !== target.policyId || current.policy.kind !== 'video-index' ||
        JSON.stringify(current.policy) !== policy) throw unavailable();
    stop.throwIfAborted();
  }
  await authorizeCurrentScope(target, signal);
  const [row] = await database.select({ termsSha256: productContracts.termsSha256 }).from(productContracts)
    .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(and(eq(productContracts.id, target.contractId), eq(productEngagements.tenantId, target.tenantId),
      eq(productEngagements.productKey, 'studio'))).limit(1);
  if (!row) throw unavailable();
  const { tenantId, projectId, contractId, artifactId } = target;
  const grant = await createStudioArtifactRightsService(database).resolveUse({
    scope: { product: 'studio', tenantId, projectId }, artifactId, contractId,
    capability: 'video-analysis', termsSha256: row.termsSha256,
  });
  if (!grant) throw unavailable();
  const store = createStudioIndexerAliasStore({ database, storage: input.storage, authorizeCurrentScope,
    writer: { ...input.writer, capacityBytes: BigInt(target.capacityBytes) } });
  const approved = { ...grant, tenantId, projectId, contractId, termsSha256: row.termsSha256 };
  const reservation = await store.reserveApproved(approved, signal);
  const result = await store.prepare(reservation.source, signal);
  // The durable store, not stdout, is the proof authority.
  return { state: result.state };
}
