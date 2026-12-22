import { and, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import type { Database } from '@/shared/db';
import { sharedJobs } from '@/shared/db/schema';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';

import { createStudioCpuProbeWorker } from './studio-cpu-probe-worker';
import { loadStudioCpuProbePlan, persistStudioCpuProbeResult } from './studio-cpu-probe-plan-store';
import { createStudioPrivateMedia } from './studio-private-media';

const route = 'studio:studio-cpu-probe-v1';
const enabled = () => process.env.MKETY_STUDIO_CPU_PROBE_WORKER_ENABLED === 'true';

/** CPU probe execution is opt-in and is only registered in the isolated shared
 * worker. The application process does not execute FFprobe.
 */
export function createStudioCpuProbeWorkerRegistration(database: Database, fetcher: typeof fetch = fetch) {
  if (!enabled()) return null;
  if (!z.uuid().safeParse(process.env.MKETY_STUDIO_STORAGE_CLIENT_ID).success) {
    throw new Error('Dedicated Studio storage identity unavailable.');
  }
  const media = createStudioPrivateMedia(database, fetcher);
  const rights = createStudioArtifactRightsService(database);
  const registration = createStudioCpuProbeWorker({
    enabled,
    ffprobe: process.env.MKETY_STUDIO_FFPROBE_PATH ?? '/usr/bin/ffprobe',
    load: ({ id, tenantId, projectId }) => loadStudioCpuProbePlan(database, id, tenantId, projectId),
    currentLease: async (jobId, token) => {
      if (!z.uuid().safeParse(jobId).success || !z.uuid().safeParse(token).success) return false;
      const [row] = await database.select({ id: sharedJobs.id }).from(sharedJobs)
        .where(and(eq(sharedJobs.id, jobId), eq(sharedJobs.product, 'studio'),
          eq(sharedJobs.operation, 'studio-cpu-probe-v1'), sql`${sharedJobs.state}->>'status' = 'leased'`,
          sql`${sharedJobs.state}->>'token' = ${token}`, gt(sharedJobs.leaseUntil, sql`clock_timestamp()`)));
      return Boolean(row);
    },
    authorizeSource: async (source, scope, signal) => {
      signal.throwIfAborted();
      const resolved = await rights.resolveUse({
        scope: { product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId },
        artifactId: source.artifactId, contractId: scope.contractId,
        capability: 'video-analysis', termsSha256: source.termsSha256,
      });
      if (!resolved || resolved.revisionId !== source.revisionId || resolved.sha256 !== source.sha256 ||
        resolved.rightsDecisionId !== source.rightsDecisionId || resolved.byteLength !== source.byteLength ||
        resolved.contentType !== source.contentType) throw new Error('Approved CPU probe source unavailable.');
    },
    readSource: (source, scope, signal) => {
      const artifact: PrivateArtifact = {
        revision: { product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId,
          artifactId: source.artifactId, revisionId: source.revisionId },
        storage: 'azure-blob', sha256: source.sha256, byteLength: source.byteLength, contentType: source.contentType,
      };
      return media.content.read(artifact, 24_000_000, signal);
    },
    persist: ({ jobId, leaseToken, requestSha256, scope, source, inspection }) => persistStudioCpuProbeResult(database, {
      jobId, leaseToken, requestSha256, planSha256: scope.planSha256, source, inspection,
    }),
  });
  return [route, registration] as const;
}
