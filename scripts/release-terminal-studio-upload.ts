import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { z } from 'zod';

import { releaseTerminalStudioUpload } from '@/features/product-contracts/server/studio-terminal-upload-release';
import { withRequestDatabase } from '@/shared/db/request';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';

async function read(path: string | undefined, max: number) {
  if (!path?.startsWith('/')) throw new Error('Evidence unavailable.');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > max) throw new Error('Evidence unavailable.');
    const data = Buffer.alloc(max + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    const after = await file.stat();
    if (bytesRead !== info.size || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw new Error('Evidence changed.');
    return data.subarray(0, bytesRead);
  } finally { await file.close(); }
}

async function main() {
  if (process.env.MKETY_STUDIO_TERMINAL_UPLOAD_RELEASE_ENABLED !== 'true' || !process.env.DATABASE_URL) throw new Error('Release disabled.');
  const readId = z.uuid().parse(process.env.MKETY_STUDIO_TERMINAL_READ_CLIENT_ID);
  const cleanupId = z.uuid().parse(process.env.MKETY_STUDIO_STAGING_CLEANUP_CLIENT_ID);
  if (readId === cleanupId || (process.env.MKETY_STUDIO_TERMINAL_READ_AUTH_MODE ?? 'managed-identity') !== 'managed-identity' ||
      (process.env.MKETY_STUDIO_STAGING_CLEANUP_AUTH_MODE ?? 'managed-identity') !== 'managed-identity') throw new Error('Identity unavailable.');
  const [payload, signature, publicKey] = await Promise.all([
    read(process.env.MKETY_STUDIO_TERMINAL_PROOF_PATH, 16_000), read(process.env.MKETY_STUDIO_TERMINAL_SIGNATURE_PATH, 64),
    read(process.env.MKETY_STUDIO_TERMINAL_PUBLIC_KEY_PATH, 4096),
  ]);
  const signal = AbortSignal.timeout(30_000);
  const result = await withRequestDatabase(database => releaseTerminalStudioUpload({ database, payload, signature, publicKey, signal,
    getReadToken: createAzureStorageTokenSource('MKETY_STUDIO_TERMINAL_READ', fetch, true),
    getCleanupToken: createAzureStorageTokenSource('MKETY_STUDIO_STAGING_CLEANUP', fetch, true) }));
  console.log(JSON.stringify(result));
}

main().catch(() => {
  console.error('Terminal Studio upload release unavailable; quota remains held.');
  process.exitCode = 1;
});
