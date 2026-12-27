import { z } from 'zod';

import { executeNextStudioIndexerAlias, executeStudioIndexerAlias, studioIndexerAliasExecutionTarget, studioIndexerAliasQueueTarget } from '@/features/ai-runtime/server/studio-indexer-alias-executor';
import { configuredStudioIndexerAliasStorage } from '@/features/ai-runtime/server/studio-indexer-alias-store';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';

/** Explicit one-shot entrypoint, not a Functions trigger. Run only in an
 * approved private CPU job with a deadline longer than the 16-minute claim. */
async function main() {
  if (process.env.MKETY_STUDIO_INDEXER_ALIAS_EXECUTOR_ENABLED !== 'true' ||
      !studioManagedAnalysisEnabled() || !process.env.DATABASE_URL) throw new Error('Executor disabled.');
  const raw = process.env.MKETY_STUDIO_INDEXER_ALIAS_TARGET;
  const queued = process.env.MKETY_STUDIO_INDEXER_ALIAS_QUEUE_TARGET;
  if (Boolean(raw) === Boolean(queued) || (raw ?? queued ?? '').length > 2048) throw new Error('Target unavailable.');
  const target = queued ? studioIndexerAliasQueueTarget.parse(JSON.parse(queued)) : studioIndexerAliasExecutionTarget.parse(JSON.parse(raw!));
  const storage = configuredStudioIndexerAliasStorage();
  if (!storage || storage.container === process.env.MKETY_STUDIO_STAGING_CONTAINER) throw new Error('Storage unavailable.');
  const aliasId = z.uuid().parse(process.env.MKETY_STUDIO_INDEXER_ALIAS_CLIENT_ID);
  const readId = z.uuid().parse(process.env.MKETY_STUDIO_INDEXER_CANONICAL_READ_CLIENT_ID);
  if (aliasId === readId ||
      (process.env.MKETY_STUDIO_INDEXER_ALIAS_AUTH_MODE ?? 'managed-identity') !== 'managed-identity' ||
      (process.env.MKETY_STUDIO_INDEXER_CANONICAL_READ_AUTH_MODE ?? 'managed-identity') !== 'managed-identity') throw new Error('Identity unavailable.');
  const writer = {
    getStorageToken: createAzureStorageTokenSource('MKETY_STUDIO_INDEXER_ALIAS', fetch, true),
    getCanonicalReadToken: createAzureStorageTokenSource('MKETY_STUDIO_INDEXER_CANONICAL_READ', fetch, true),
  };
  const signal = AbortSignal.timeout(15 * 60_000);
  const result = await withRequestDatabase(database => queued
    ? executeNextStudioIndexerAlias({ database, target, storage, writer, signal })
    : executeStudioIndexerAlias({ database, target, storage, writer, signal }));
  console.log(JSON.stringify({ state: result.state }));
  if (result.state !== 'ready' && result.state !== 'idle') process.exitCode = 2;
}

main().catch(() => {
  // Never emit tokens, signed URLs, raw request/response errors or connection strings.
  console.error('Studio Indexer alias execution failed; inspect the durable claim before any retry.');
  process.exitCode = 1;
});
