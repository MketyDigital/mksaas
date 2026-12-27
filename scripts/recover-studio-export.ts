import { z } from 'zod';

import { recoverStudioExport, studioExportRecoveryTarget } from '@/features/ai-runtime/server/studio-export-recovery';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';

async function main() {
  if (process.env.MKETY_STUDIO_EXPORT_RECOVERY_ENABLED !== 'true' || !process.env.DATABASE_URL) throw new Error('Recovery disabled.');
  const raw = process.env.MKETY_STUDIO_EXPORT_RECOVERY_TARGET;
  if (!raw || raw.length > 2048) throw new Error('Recovery target unavailable.');
  const target = studioExportRecoveryTarget.parse(JSON.parse(raw));
  const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT, container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
  if (!account || !container) throw new Error('Recovery storage unavailable.');
  z.uuid().parse(process.env.MKETY_STUDIO_EXPORT_RECOVERY_READ_CLIENT_ID);
  if ((process.env.MKETY_STUDIO_EXPORT_RECOVERY_READ_AUTH_MODE ?? 'managed-identity') !== 'managed-identity') throw new Error('Recovery identity unavailable.');
  const getReadToken = createAzureStorageTokenSource('MKETY_STUDIO_EXPORT_RECOVERY_READ', fetch, true);
  const signal = AbortSignal.timeout(15 * 60_000);
  const result = await withRequestDatabase(database => recoverStudioExport({ database, target, account, container, getReadToken, signal }));
  console.log(JSON.stringify(result));
  if (result.state !== 'completed') process.exitCode = 2;
}

main().catch(() => {
  console.error('Studio export recovery unavailable; durable claims remain held.');
  process.exitCode = 1;
});
