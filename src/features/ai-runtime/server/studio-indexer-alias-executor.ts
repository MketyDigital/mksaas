import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements, studioIndexerAliases } from '@/shared/db/schema';
import { studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';

import { createStudioIndexerAliasStore } from './studio-indexer-alias-store';
import { studioMediaTariff } from './studio-media-runtime';

export const studioIndexerAliasQueueTarget = z.strictObject({
  tenantId: z.uuid(), projectId: z.uuid(), contractId: z.uuid(), policyId: z.uuid(),
});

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

/** One bounded queue tick in an approved private executor. No web identity,
 * no work on other agreements, no selection of a previously attempted row.
 * The exact policy must include an explicit storage capacity. */
export async function executeNextStudioIndexerAlias(input: {
  database: Database;
  target: unknown;
  storage: Storage;
  writer: Omit<Writer, 'capacityBytes'>;
  signal: AbortSignal;
}) {
  if (process.env.MKETY_STUDIO_INDEXER_ALIAS_EXECUTOR_ENABLED !== 'true' ||
      process.env.MKETY_STUDIO_INDEXER_ALIAS_RESERVATIONS_ENABLED !== 'true' ||
      !studioManagedAnalysisEnabled()) throw unavailable();
  const target = studioIndexerAliasQueueTarget.parse(input.target);
  const { database, storage, signal } = input;
  signal.throwIfAborted();
  const selected = await studioMediaTariff(database, target, 'video-index');
  if (!selected || selected.row.id !== target.policyId || selected.policy.kind !== 'video-index' ||
      selected.policy.aliasCapacityBytes === undefined) throw unavailable();
  const capacityBytes = BigInt(selected.policy.aliasCapacityBytes);
  const policy = JSON.stringify(selected.policy);
  const table = studioIndexerAliases;
  const [candidate] = await database.select().from(table).where(and(
    eq(table.account, storage.account), eq(table.container, storage.container), eq(table.canonicalContainer, storage.canonicalContainer),
    eq(table.tenantId, target.tenantId), eq(table.projectId, target.projectId), eq(table.contractId, target.contractId),
    isNull(table.attemptId), isNull(table.versionId),
  )).orderBy(asc(table.createdAt), asc(table.id)).limit(1);
  if (!candidate) return { state: 'idle' as const };
  const store = createStudioIndexerAliasStore({ database, storage,
    async authorizeCurrentScope(scope, stop) {
      stop.throwIfAborted();
      if (scope.tenantId !== target.tenantId || scope.projectId !== target.projectId || scope.contractId !== target.contractId) throw unavailable();
      const current = await studioMediaTariff(database, scope, 'video-index');
      if (!current || current.row.id !== target.policyId || current.policy.kind !== 'video-index' ||
          JSON.stringify(current.policy) !== policy) throw unavailable();
      stop.throwIfAborted();
    }, writer: { ...input.writer, capacityBytes } });
  const source = { tenantId: candidate.tenantId, projectId: candidate.projectId, contractId: candidate.contractId,
    artifactId: candidate.artifactId, revisionId: candidate.revisionId, rightsDecisionId: candidate.rightsDecisionId,
    termsSha256: candidate.termsSha256, uploadSessionId: candidate.uploadSessionId, manifestSha256: candidate.manifestSha256,
    sha256: candidate.sha256, byteLength: candidate.byteLength, contentType: 'video/mp4' as const };
  // Recheck the exact persisted reservation and capacity before attempting any writes.
  if (candidate.byteLength > Number(capacityBytes)) throw unavailable();
  const result = await store.prepare(source, signal);
  return { state: result.state };
}
