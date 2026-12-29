import { S3Client } from '@aws-sdk/client-s3';
import { app } from '@azure/functions';
import { ManagedIdentityCredential } from '@azure/identity';

import { createSharedJobWorker } from '@/features/ai-runtime/server/shared-job-worker';
import { configuredStudioVideoOutputRecovery } from '@/features/ai-runtime/server/studio-video-output-recovery';
import { recoverStudioVideoJobs, recoverStudioVideoNonDispatch } from '@/features/ai-runtime/server/studio-video-recovery';
import { configuredStudioVideoNonDispatchLookup } from '@/features/ai-runtime/server/studio-video-transport';
import { cleanupNextStudioLargeUpload, finalizeNextStudioLargeUpload, recoverNextStudioLargeUpload } from '@/features/product-contracts/server/studio-large-upload-sessions';
import { finalizeRecoveredWorkspaceSandboxTasks, recoverWorkspaceSandboxDispatches } from '@/features/projects/workspaces/ai/workspace-sandbox-recovery-store';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { createArtifactVerificationHandlers } from '@/shared/infrastructure/artifact-verification-job';
import { createAzureBlobArtifactContent } from '@/shared/infrastructure/azure-blob-artifact-content';
import { createAzureBlobDelegationKeySource } from '@/shared/infrastructure/azure-blob-artifact-grants';
import { createAzureJobDelivery } from '@/shared/infrastructure/azure-job-delivery';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { readAzureStudioStagingIdentity } from '@/shared/infrastructure/azure-studio-direct-upload';
import { inspectAzureStudioPromotion, promoteAzureStudioStaging } from '@/shared/infrastructure/azure-studio-promotion';
import { cleanupAzureStudioStaging } from '@/shared/infrastructure/azure-studio-staging-cleanup';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import type { JobProviderStatusLookup } from '@/shared/infrastructure/job-provider-status';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { createPrivateArtifactContent, type PrivateObjectContent } from '@/shared/infrastructure/private-artifact-content';
import { createR2ArtifactContent } from '@/shared/infrastructure/r2-artifact-content';
import type { WorkspaceSandboxRecoveryProvider } from '@/shared/sandbox/workspace-recovery';

import { registerSharedJobTriggers } from './triggers';

export function startSharedJobFunctions(
  handlers: ReadonlyMap<string, JobHandlerRegistration>,
  statusLookups?: ReadonlyMap<string, JobProviderStatusLookup>,
  sandboxRecoveryProviders: readonly WorkspaceSandboxRecoveryProvider[] = [],
) {
  const account = process.env.MKETY_SHARED_JOB_STORAGE_ACCOUNT ?? '';
  const queueName = process.env.MKETY_SHARED_JOB_QUEUE ?? '';
  if (!process.env.DATABASE_URL) throw new Error('Shared jobs require a database connection.');
  const blobAccount = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT;
  const blobContainer = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
  if (Boolean(blobAccount) !== Boolean(blobContainer)) throw new Error('Shared job Blob configuration is incomplete.');
  const r2Account = process.env.MKETY_SHARED_JOB_R2_ACCOUNT;
  const r2Bucket = process.env.MKETY_SHARED_JOB_R2_BUCKET;
  const accessKeyId = process.env.MKETY_SHARED_JOB_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.MKETY_SHARED_JOB_R2_SECRET_ACCESS_KEY;
  const hasR2 = Boolean(r2Account || r2Bucket || accessKeyId || secretAccessKey);
  if (hasR2 && (!r2Account || !/^[a-f0-9]{32}$/.test(r2Account) || !r2Bucket || !accessKeyId || !secretAccessKey || !blobAccount)) {
    throw new Error('Shared job standby R2 configuration is incomplete.');
  }
  const consumesJobs = handlers.size > 0 || Boolean(blobAccount);
  if (consumesJobs && process.env.MKETY_SHARED_JOB_STORAGE__queueServiceUri !== `https://${account}.queue.core.windows.net`) {
    throw new Error('The shared job sender and trigger must use the same Azure Storage account.');
  }
  const identity = process.env.MKETY_SHARED_JOB_STORAGE__clientId;
  if (consumesJobs && identity && process.env.MKETY_SHARED_JOB_STORAGE__credential !== 'managedidentity') {
    throw new Error('A user-assigned queue identity requires the managedidentity binding credential.');
  }
  const credential = identity ? new ManagedIdentityCredential({ clientId: identity }) : new ManagedIdentityCredential();
  async function getStorageToken(signal: AbortSignal) {
    const token = await credential.getToken('https://storage.azure.com/.default', { abortSignal: signal });
    if (!token?.token) throw new Error('Azure Storage managed identity returned no token.');
    return token.token;
  }
  const queue = createAzureJobDelivery({ account, queue: queueName, getStorageToken });
  const activeHandlers = new Map(handlers);
  if (blobAccount && blobContainer) {
    const blob = createAzureBlobArtifactContent({ account: blobAccount, container: blobContainer, getStorageToken });
    const stores = new Map<PrivateObjectContent['provider'], PrivateObjectContent>([[blob.provider, blob]]);
    if (r2Account && r2Bucket && accessKeyId && secretAccessKey) {
      const client = new S3Client({
        endpoint: `https://${r2Account}.r2.cloudflarestorage.com`,
        region: 'auto',
        credentials: { accessKeyId, secretAccessKey },
      });
      const r2 = createR2ArtifactContent(client, r2Bucket);
      stores.set(r2.provider, r2);
    }
    const content = createPrivateArtifactContent({ index: createPostgresArtifactIndex(db), stores, active: blob.provider });
    for (const [route, handler] of createArtifactVerificationHandlers(content)) {
      if (activeHandlers.has(route)) throw new Error('Shared job handler was registered twice.');
      activeHandlers.set(route, handler);
    }
  }
  const worker = createSharedJobWorker({
    lease: { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 60_000 },
    queue,
    handlers: activeHandlers,
    statusLookups,
    allowT4: process.env.MKETY_SHARED_JOB_ALLOW_T4 === 'true',
  });
  const lookup = configuredStudioVideoNonDispatchLookup();
  if (process.env.MKETY_STUDIO_VIDEO_RECOVERY_ENABLED === 'true' || lookup) {
    app.timer('recoverStudioVideoAccounting', {
      schedule: '30 */5 * * * *', useMonitor: true,
      handler: async (_timer, context) => {
        const counts = await withRequestDatabase(async database => ({
          ...(process.env.MKETY_STUDIO_VIDEO_RECOVERY_ENABLED === 'true' ? await recoverStudioVideoJobs(database) : {}),
          ...(lookup ? await recoverStudioVideoNonDispatch(database,lookup,5,configuredStudioVideoOutputRecovery(database)) : {}),
        }));
        context.log('Studio video recovery completed.', counts);
      },
    });
  }
  if (process.env.MKETY_STUDIO_DIRECT_MEDIA_WORKER_ENABLED === 'true') {
    const stagingContainer = process.env.MKETY_STUDIO_STAGING_CONTAINER;
    const cleanupEnabled = process.env.MKETY_STUDIO_STAGING_CLEANUP_ENABLED === 'true';
    const recoveryEnabled = process.env.MKETY_STUDIO_SEALED_RECOVERY_ENABLED === 'true';
    const identityPrefixes = ['MKETY_STUDIO_PROMOTION', 'MKETY_STUDIO_PROMOTION_SIGNER',
      ...(cleanupEnabled ? ['MKETY_STUDIO_STAGING_CLEANUP'] : []),
      ...(recoveryEnabled ? ['MKETY_STUDIO_SEALED_RECOVERY'] : [])];
    const clientIds = identityPrefixes.map(prefix => process.env[prefix + '_CLIENT_ID']?.trim().toLowerCase());
    if (!blobAccount || !blobContainer || !stagingContainer || stagingContainer === blobContainer ||
        clientIds.some(id => !id) || new Set(clientIds).size !== clientIds.length) {
      throw new Error('Studio promotion configuration unavailable.');
    }
    const promotionToken = createAzureStorageTokenSource('MKETY_STUDIO_PROMOTION', fetch, true);
    const promotionWriteKey = createAzureBlobDelegationKeySource({ account: blobAccount,
      getStorageToken: createAzureStorageTokenSource('MKETY_STUDIO_PROMOTION_SIGNER', fetch, true) });
    if (cleanupEnabled) {
      const cleanupToken = createAzureStorageTokenSource('MKETY_STUDIO_STAGING_CLEANUP', fetch, true);
      app.timer('cleanupStudioDirectMedia', {
        schedule: '45 */5 * * * *', useMonitor: true,
        handler: async (_timer, context) => {
          const signal = AbortSignal.timeout(30_000);
          const cleaned = await withRequestDatabase(database => cleanupNextStudioLargeUpload(database, (target, taskSignal) =>
            cleanupAzureStudioStaging({ ...target, account: blobAccount, stagingContainer, artifactContainer: blobContainer,
              getStorageToken: cleanupToken }, taskSignal), signal));
          context.log('Studio staging cleanup.', { cleaned });
        },
      });
    }
    if (recoveryEnabled) {
      const recoveryToken = createAzureStorageTokenSource('MKETY_STUDIO_SEALED_RECOVERY', fetch, true);
      app.timer('recoverStudioDirectMedia', {
        schedule: '30 */5 * * * *', useMonitor: true,
        handler: async (_timer, context) => {
          const signal = AbortSignal.timeout(10 * 60_000);
          const recovered = await withRequestDatabase(database => recoverNextStudioLargeUpload(database, async ({ artifact, manifest }, taskSignal) => {
            const observation = await inspectAzureStudioPromotion({ account: blobAccount, artifactContainer: blobContainer, artifact, manifest,
              getStorageToken: recoveryToken }, taskSignal);
            if (observation === 'verified') return true;
            context.log('Studio sealed upload claim retained.', { observation });
            return false;
          }, signal));
          context.log('Studio sealed upload recovery.', { recovered });
        },
      });
    }
    app.timer('finalizeStudioDirectMedia', {
      schedule: '15 */5 * * * *', useMonitor: true,
      handler: async (_timer, context) => {
        const signal = AbortSignal.timeout(10 * 60_000);
        const completed = await withRequestDatabase(database => finalizeNextStudioLargeUpload(database, async ({ artifact, sessionId, manifest, writeExpiresAt }, taskSignal) => {
          const sourceEtag = await readAzureStudioStagingIdentity({
            account: blobAccount, container: stagingContainer, tenantId: artifact.revision.tenantId,
            sessionId, byteLength: manifest.byteLength, getStorageToken: promotionToken,
          }, taskSignal);
          await promoteAzureStudioStaging({
            account: blobAccount, stagingContainer, artifactContainer: blobContainer,
            sessionId, sourceEtag, artifact, manifest, writeExpiresAt, getWriteDelegationKey: promotionWriteKey,
            getStorageToken: promotionToken,
          }, taskSignal);
        }, signal));
        context.log('Studio direct media finalization.', { completed });
      },
    });
  }
  const recoveryProviders = [...sandboxRecoveryProviders];
  const providerKeys = new Set(recoveryProviders.map((adapter) => JSON.stringify([adapter.provider, adapter.version])));
  if (providerKeys.size !== recoveryProviders.length || recoveryProviders.length > 4) {
    throw new Error('Invalid shared job sandbox recovery provider registry.');
  }
  registerSharedJobTriggers(app, worker, queueName, consumesJobs, recoveryProviders.length
    ? (signal) => withRequestDatabase(async (database) => {
      let sandboxRevoked = 0;
      let sandboxHeld = 0;
      for (const adapter of recoveryProviders) {
        if (signal.aborted) break;
        const counts = await recoverWorkspaceSandboxDispatches(database, adapter, signal, 2);
        sandboxRevoked += counts.sandboxRevoked;
        sandboxHeld += counts.sandboxHeld;
      }
      const finalized = signal.aborted ? { sandboxFinalized: 0 } : await finalizeRecoveredWorkspaceSandboxTasks(database, signal, 5);
      return { sandboxRevoked, sandboxHeld, ...finalized };
    }) : undefined);
}
