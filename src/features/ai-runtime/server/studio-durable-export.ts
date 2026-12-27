import { and, eq, gt, sql } from 'drizzle-orm';
import { lstat, mkdir, realpath, rmdir, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';

import { calculateCapabilityCharge, normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import { studioCpuRenderOutputIdentity } from '@/features/product-contracts/server/studio-cpu-render-provenance';
import type { Database } from '@/shared/db';
import { privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioCpuRenderPlans } from '@/shared/db/schema';
import { createAzureStorageTokenSource } from '@/shared/infrastructure/azure-storage-identity';
import { createAzureStudioExportSink, verifyAzureStudioExport } from '@/shared/infrastructure/azure-studio-export';
import type { JobHandler } from '@/shared/infrastructure/job-consumer';
import { createPostgresArtifactIndex } from '@/shared/infrastructure/postgres-artifact-index';
import { executeStudioExport } from '@/shared/media/cpu-executor';
import { planCpuProcessing } from '@/shared/media/cpu-processing';
import { requireStudioExportTransition, studioExportState, type StudioExportState } from '@/shared/media/studio-export-state';

import type { StudioCpuRenderAdmissionHold } from './studio-cpu-render-registration';
import type { loadStudioCpuRenderPlan } from './studio-cpu-render-plan-store';

type Job = Parameters<JobHandler>[0];
type Plan = NonNullable<Awaited<ReturnType<typeof loadStudioCpuRenderPlan>>>;
type Source = ReturnType<typeof planCpuProcessing>['sources'][number];
type Reader = Pick<Database, 'select'>;
type Result = Extract<Parameters<StudioCpuRenderAdmissionHold['settle']>[0], { status: 'completed' }>['result'];
const unavailable = () => new Error('Studio export unavailable.');
export type StudioLargeExportPolicy = { policyId: string; maxBytes: number; capacityBytes: bigint; assertCurrent(signal: AbortSignal): Promise<void> };

/** Dedicated mount, single local writer. Observed capacity is not a substitute
 * for the platform's independently enforced scratch quota. */
async function acquireScratch(maxBytes: number, signal: AbortSignal) {
  const root = process.env.MKETY_STUDIO_EXPORT_SCRATCH_ROOT;
  const ceiling = process.env.MKETY_STUDIO_EXPORT_SCRATCH_BYTES;
  if (!root?.startsWith('/') || root === '/' || !ceiling || !/^[1-9][0-9]{0,11}$/.test(ceiling)) throw unavailable();
  const meta = await lstat(root);
  if (!meta.isDirectory() || meta.isSymbolicLink() || (meta.mode & 0o077) !== 0 || await realpath(root) !== root ||
      (await stat(dirname(root))).dev === meta.dev) throw unavailable();
  const fs = await statfs(root, { bigint: true });
  if (fs.blocks * fs.bsize > BigInt(ceiling) || fs.bavail * fs.bsize < BigInt(maxBytes) + 512_000_000n) throw unavailable();
  signal.throwIfAborted();
  const lock = join(root, '.mkety-export-exclusive');
  await mkdir(lock, { mode: 0o700 });
  const lockMeta = await lstat(lock);
  return { root, maxOutputBytes: maxBytes, async assertCurrent(stop: AbortSignal) {
    stop.throwIfAborted();
    const current = await lstat(root), currentLock = await lstat(lock);
    if (current.dev !== meta.dev || current.ino !== meta.ino ||
        currentLock.ino !== lockMeta.ino || currentLock.dev !== lockMeta.dev) throw unavailable();
  }, async release() {
    const current = await lstat(lock);
    if (current.ino !== lockMeta.ino || current.dev !== lockMeta.dev) throw unavailable();
    await rmdir(lock);
  } };
}

/** Reserve an exact export attempt under the current render hold and lease.
 * Persist the manifest before commit. Publish only after version verification
 * and settlement. Unknown writes never cause an automatic replay. */
export async function runStudioDurableExport(input: {
  database: Database; job: Job; plan: Plan; policy: StudioLargeExportPolicy; signal: AbortSignal;
  authorizeSources(signal: AbortSignal): Promise<void>;
  readSource(source: Source, signal: AbortSignal): Promise<Uint8Array>;
  settle(result: Result): Promise<void>;
  fetcher: typeof fetch;
}) {
  const { database, job, plan, policy, signal } = input;
  const { tenantId, projectId } = job;
  const scope = { product: 'studio' as const, tenantId, projectId };
  const identity = studioCpuRenderOutputIdentity({ tenantId, projectId, contractId: plan.contractId, jobId: job.id });
  const render = planCpuProcessing(plan.request);
  if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true' || render.output !== 'output.mp4' ||
      job.state.status !== 'leased' || policy.capacityBytes < BigInt(policy.maxBytes)) throw unavailable();
  const account = process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT;
  const container = process.env.MKETY_SHARED_JOB_BLOB_CONTAINER;
  const readId = z.uuid().parse(process.env.MKETY_STUDIO_EXPORT_READ_CLIENT_ID);
  const writeId = z.uuid().parse(process.env.MKETY_STUDIO_EXPORT_WRITE_CLIENT_ID);
  if (!account || !container || readId === writeId ||
      (process.env.MKETY_STUDIO_EXPORT_READ_AUTH_MODE ?? 'managed-identity') !== 'managed-identity' ||
      (process.env.MKETY_STUDIO_EXPORT_WRITE_AUTH_MODE ?? 'managed-identity') !== 'managed-identity') throw unavailable();
  const table = studioCpuRenderPlans;
  const lease = job.state.token;
  const live = and(eq(sharedJobs.id, job.id), eq(sharedJobs.tenantId, tenantId), eq(sharedJobs.projectId, projectId),
    eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-cpu-render-v1'), eq(sharedJobs.requestSha256, plan.requestSha256),
    sql`${sharedJobs.state}->>'status' = 'leased' AND ${sharedJobs.state}->>'token' = ${lease}`,
    gt(sharedJobs.leaseUntil, sql`clock_timestamp()`));
  const exactPlan = and(eq(table.jobId, job.id), eq(table.contractId, plan.contractId), eq(table.planSha256, plan.planSha256));
  async function current(reader: Reader, stop: AbortSignal) {
    stop.throwIfAborted();
    const [row] = await reader.select({ id: sharedJobs.id }).from(sharedJobs).where(live);
    if (!row) throw unavailable();
  }
  async function authorize(stop: AbortSignal) {
    if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true') throw unavailable();
    await current(database, stop);
    await policy.assertCurrent(stop);
    await input.authorizeSources(stop);
    stop.throwIfAborted();
  }
  let state: StudioExportState = studioExportState.parse({ phase: 'reserved', attemptId: crypto.randomUUID(),
    artifactId: crypto.randomUUID(), revisionId: crypto.randomUUID(), leaseToken: lease,
    policyId: policy.policyId, planSha256: plan.planSha256, maxBytes: policy.maxBytes });
  await authorize(signal);
  await database.transaction(async tx => {
    const [agreement] = await tx.select({ id: productContracts.id }).from(productContracts)
      .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
      .where(and(eq(productContracts.id, plan.contractId), eq(productEngagements.tenantId, tenantId), eq(productEngagements.productKey, 'studio')))
      .for('update');
    if (!agreement) throw unavailable();
    await current(tx, signal);
    const [hold] = await tx.select().from(productContractUsage).where(and(eq(productContractUsage.contractId, plan.contractId),
      eq(productContractUsage.requestKey, identity.requestKey), eq(productContractUsage.status, 'held'))).for('update');
    if (!hold?.pricingSnapshot || normalizeCapabilityPrice(hold.pricingSnapshot).price.routeId !== policy.policyId ||
        hold.capability !== 'video-render') throw unavailable();
    const [stored] = await tx.select().from(table).where(exactPlan).for('update');
    if (!stored || stored.exportState || stored.result) throw unavailable();
    const [usage] = await tx.select({ bytes: sql<string>`coalesce(sum((${table.exportState}->>'maxBytes')::bigint), 0)::text` })
      .from(table).where(eq(table.contractId, plan.contractId));
    if (!usage || BigInt(usage.bytes) + BigInt(policy.maxBytes) > policy.capacityBytes) throw unavailable();
    await tx.update(table).set({ exportState: state }).where(exactPlan);
  });
  const scratch = await acquireScratch(policy.maxBytes, signal);
  try {
    const revision = { ...scope, artifactId: state.artifactId, revisionId: state.revisionId };
    const storage = { account, container, fetcher: input.fetcher };
    const getReadToken = createAzureStorageTokenSource('MKETY_STUDIO_EXPORT_READ', input.fetcher, true);
    const getWriteToken = createAzureStorageTokenSource('MKETY_STUDIO_EXPORT_WRITE', input.fetcher, true);
    const target = { revision, attemptId: state.attemptId, authorize };
    const sink = createAzureStudioExportSink({ ...storage, getWriteToken }, { ...target, maxBytes: state.maxBytes });
    async function transition(next: StudioExportState, publishResult?: Result) {
      const checked = requireStudioExportTransition(state, next);
      await authorize(signal);
      await database.transaction(async tx => {
        const [jobRow] = await tx.select({ id: sharedJobs.id }).from(sharedJobs).where(live).for('update');
        const [row] = await tx.select().from(table).where(exactPlan).for('update');
        if (!jobRow || !row || JSON.stringify(studioExportState.parse(row.exportState)) !== JSON.stringify(state)) throw unavailable();
        if (checked.phase === 'staged') {
          await tx.insert(privateArtifactRevisions).values({ ...revision, idempotencyKey: identity.artifactKey,
            storage: 'azure-blob', sha256: checked.manifest.sha256, byteLength: checked.manifest.byteLength, contentType: 'video/mp4' });
        }
        if (checked.phase === 'published') {
          const [hold] = await tx.select().from(productContractUsage).where(and(eq(productContractUsage.contractId, plan.contractId),
            eq(productContractUsage.requestKey, identity.requestKey), eq(productContractUsage.status, 'settled'))).for('update');
          if (!hold?.pricingSnapshot || !hold.providerReceipt || !publishResult || publishResult.artifactId !== revision.artifactId) throw unavailable();
          const charge = calculateCapabilityCharge(hold.pricingSnapshot, hold.providerReceipt);
          if (charge.actual !== hold.actualMinor || charge.providerActual !== hold.actualProviderCostUsdMicros ||
              charge.reserved !== hold.reservedMinor || charge.providerReserved !== hold.reservedProviderCostUsdMicros) throw unavailable();
          await createPostgresArtifactIndex(tx).markReady({ revision, storage: 'azure-blob',
            sha256: checked.manifest.sha256, byteLength: checked.manifest.byteLength, contentType: 'video/mp4' }, signal);
        }
        await tx.update(table).set({ exportState: checked, ...(publishResult ? { result: publishResult, completedAt: new Date() } : {}) }).where(exactPlan);
        signal.throwIfAborted();
      });
      state = checked;
    }
    const manifest = await executeStudioExport(plan.request, {
      ffmpeg: process.env.MKETY_STUDIO_FFMPEG_PATH ?? '/usr/bin/ffmpeg',
      ffprobe: process.env.MKETY_STUDIO_FFPROBE_PATH ?? '/usr/bin/ffprobe',
      signal, authorize: () => authorize(signal), readSource: input.readSource, scratchLease: scratch, stageBlock: sink.stageBlock,
    });
    await transition({ ...state, phase: 'staged', manifest });
    const versionId = await sink.commit(manifest, signal);
    const proof = await verifyAzureStudioExport({ ...storage, getReadToken }, { ...target, versionId, manifest }, signal);
    await transition({ ...state, phase: 'verified', manifest: proof.manifest, versionId: proof.versionId });
    const result: Result = { artifactId: revision.artifactId, status: 'rights-review-required',
      sha256: manifest.sha256, contentType: 'video/mp4', durationMs: render.expectedDurationMs, version: 'cpu-processing-v1', compute: 'cpu' };
    await input.settle(result);
    await transition({ ...state, phase: 'published', manifest: proof.manifest, versionId: proof.versionId }, result);
    return result;
  } finally { await scratch.release(); }
}
