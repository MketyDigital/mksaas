/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { DEFAULT_SANDBOX_LIMITS } from '@/shared/sandbox/contracts';

import { createWorkspaceSandboxPreviewStore } from './workspace-sandbox-preview-store';
import { createWorkspaceSandboxNativeAllocationStore } from './workspace-sandbox-native-allocation';
import { finalizeRecoveredWorkspaceSandboxTasks, recordWorkspaceSandboxDispatch, recoverWorkspaceSandboxDispatches, revokeWorkspaceSandboxDispatch } from './workspace-sandbox-recovery-store';
import { cancelWorkspaceSandboxTask, enqueueWorkspaceSandboxTask, loadWorkspaceSandboxTaskPlan, persistWorkspaceSandboxTaskResult, readWorkspaceSandboxTaskResult } from './workspace-sandbox-task-plan-store';

it('journals a leased dispatch before creation and retries only orphan recovery until confirmed', async () => {
  const pg = new PGlite();
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const projectId = '00000000-0000-4000-8000-000000000002';
  try {
    await pg.exec(`CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE saas_template.users (id text PRIMARY KEY);
      INSERT INTO saas_template.projects VALUES ('${projectId}', '${tenantId}');
      INSERT INTO saas_template.users VALUES ('user-fixture');`);
    for (const file of ['0052_shared_job_delivery', '0053_shared_job_inputs', '0054_shared_gpu_slots', '0084_workspace_sandbox_task_plans', '0085_workspace_sandbox_recoveries', '0086_workspace_sandbox_cancellation', '0087_workspace_sandbox_native_allocation', '0088_workspace_sandbox_preview']) {
      await pg.exec(readFileSync('src/shared/db/migrations/' + file + '.sql', 'utf8'));
    }
    const database = drizzle(pg) as unknown as Database;
    const scope = { product: 'ai-workspace' as const, tenantId, projectId, userId: 'user-fixture' };
    const source = { revision: { product: scope.product, tenantId, projectId,
      artifactId: '00000000-0000-4000-8000-000000000003', revisionId: '00000000-0000-4000-8000-000000000004' },
      sha256: 'a'.repeat(64), storage: 'azure-blob' as const, contentType: 'application/zip' as const, byteLength: 1 };
    const submitted = await enqueueWorkspaceSandboxTask(database, {
      scope, source, task: 'build', operationKey: '00000000-0000-4000-8000-000000000005',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const jobs = createPostgresJobDelivery(database, { maxAttempts: 3, leaseMs: 600_000, retryDelayMs: 30_000 });
    const job = await jobs.claim({ version: 1, jobId: submitted.jobId });
    if (!job) throw new Error('Missing fixture lease.');
    const input = { jobId: job.id, tenantId, projectId, leaseToken: job.state.token };
    const revoke = jest.fn().mockRejectedValueOnce(new Error('ambiguous')).mockResolvedValue(undefined);
    const adapter = { provider: 'fixture', version: 'v1', revoke };
    const signal = new AbortController().signal;
    await expect(recordWorkspaceSandboxDispatch(database, { ...input,
      leaseToken: '00000000-0000-4000-8000-000000000006' }, adapter)).rejects.toThrow('lease');
    await recordWorkspaceSandboxDispatch(database, input, adapter);
    // Enabling preview status must never break ordinary leased build status.
    await expect(createWorkspaceSandboxPreviewStore(database).findLease({ ...scope, sessionId: job.id })).resolves.toBeNull();
    await expect(recordWorkspaceSandboxDispatch(database, input, adapter)).rejects.toThrow('already');
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 0 });
    expect(revoke).not.toHaveBeenCalled();
    const second = await enqueueWorkspaceSandboxTask(database, {
      scope, source, task: 'test', operationKey: '00000000-0000-4000-8000-000000000007',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const other = await jobs.claim({ version: 1, jobId: second.jobId });
    if (!other) throw new Error('Missing second fixture lease.');
    await expect(recordWorkspaceSandboxDispatch(database, {
      jobId: other.id, tenantId, projectId, leaseToken: other.state.token,
    }, adapter)).rejects.toThrow('already active');
    await jobs.settle(other.id, other.state.token, 'not-dispatched');
    await jobs.settle(job.id, job.state.token, 'unknown');
    // The journal must still be usable after the originating user is deleted.
    await pg.exec("DELETE FROM saas_template.users WHERE id = 'user-fixture'");
    await expect(recoverWorkspaceSandboxDispatches(database, { ...adapter, version: 'v2' }, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 0 });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 1 });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 1, sandboxHeld: 0 });
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke.mock.calls[1][0]).toMatchObject({ sandboxId: job.id, scope });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 0 });
    const journal = await pg.query('SELECT plan, revoked_at, active_user_id FROM saas_template.workspace_sandbox_recoveries');
    expect(journal.rows[0]).toMatchObject({ plan: null, active_user_id: null, revoked_at: expect.anything() });
    const state = await pg.query("SELECT state->>'status' AS status FROM saas_template.shared_jobs WHERE id = $1", [job.id]);
    expect(state.rows[0]).toMatchObject({ status: 'reconcile' });
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 0 });

    // A different user has a result durably written before a crash in cleanup.
    await pg.exec("INSERT INTO saas_template.users VALUES ('user-result')");
    const resultTask = await enqueueWorkspaceSandboxTask(database, {
      scope: { ...scope, userId: 'user-result' }, source, task: 'build',
      operationKey: '00000000-0000-4000-8000-000000000008', limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const resultJob = await jobs.claim({ version: 1, jobId: resultTask.jobId });
    if (!resultJob) throw new Error('Missing result fixture lease.');
    const resultInput = { jobId: resultJob.id, tenantId, projectId, leaseToken: resultJob.state.token };
    await recordWorkspaceSandboxDispatch(database, resultInput, adapter);
    const prepared = await loadWorkspaceSandboxTaskPlan(database, resultJob.id, tenantId, projectId);
    if (!prepared) throw new Error('Missing result plan.');
    await persistWorkspaceSandboxTaskResult(database, {
      jobId: resultJob.id, leaseToken: resultJob.state.token, requestSha256: prepared.requestSha256,
      planSha256: prepared.planSha256, result: { status: 'succeeded', output: 'built', outputTruncated: false, runtimeMs: 1 },
    });
    await jobs.settle(resultJob.id, resultJob.state.token, 'unknown');
    const owner = { jobId: resultJob.id, tenantId, projectId, userId: 'user-result' };
    await expect(readWorkspaceSandboxTaskResult(database, owner)).resolves.toEqual({ state: 'reconcile' });
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 0 });
    await revokeWorkspaceSandboxDispatch(database, resultInput, adapter, signal);
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 1 });
    await expect(readWorkspaceSandboxTaskResult(database, owner)).resolves.toMatchObject({ state: 'completed', result: { output: 'built' } });
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 0 });

    const cancelScope = { ...scope, userId: 'user-result' };
    const queued = await enqueueWorkspaceSandboxTask(database, {
      scope: cancelScope, source, task: 'test', operationKey: '00000000-0000-4000-8000-000000000009',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const queuedOwner = { ...owner, jobId: queued.jobId };
    await expect(cancelWorkspaceSandboxTask(database, { ...queuedOwner, userId: 'wrong-user' })).resolves.toBeNull();
    await expect(cancelWorkspaceSandboxTask(database, queuedOwner)).resolves.toEqual({ state: 'cancelled' });
    await expect(jobs.claim({ version: 1, jobId: queued.jobId })).resolves.toBeNull();
    await expect(readWorkspaceSandboxTaskResult(database, queuedOwner)).resolves.toEqual({ state: 'cancelled' });

    const active = await enqueueWorkspaceSandboxTask(database, {
      scope: cancelScope, source, task: 'run', operationKey: '00000000-0000-4000-8000-000000000010',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const activeJob = await jobs.claim({ version: 1, jobId: active.jobId });
    if (!activeJob) throw new Error('Missing active fixture lease.');
    const activeOwner = { ...owner, jobId: activeJob.id };
    const activeInput = { jobId: activeJob.id, tenantId, projectId, leaseToken: activeJob.state.token };
    await recordWorkspaceSandboxDispatch(database, activeInput, adapter);
    await expect(cancelWorkspaceSandboxTask(database, activeOwner)).resolves.toEqual({ state: 'cancelling' });
    await expect(readWorkspaceSandboxTaskResult(database, activeOwner)).resolves.toEqual({ state: 'cancelling' });
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 0 });
    await revokeWorkspaceSandboxDispatch(database, activeInput, adapter, signal);
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 1 });
    await expect(readWorkspaceSandboxTaskResult(database, activeOwner)).resolves.toEqual({ state: 'cancelled' });
    await expect(cancelWorkspaceSandboxTask(database, activeOwner)).resolves.toEqual({ state: 'cancelled' });

    const nativeTask = await enqueueWorkspaceSandboxTask(database, {
      scope: cancelScope, source, task: 'run', operationKey: '00000000-0000-4000-8000-000000000011',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const nativeJob = await jobs.claim({ version: 1, jobId: nativeTask.jobId });
    if (!nativeJob) throw new Error('Missing native fixture lease.');
    await recordWorkspaceSandboxDispatch(database, {
      jobId: nativeJob.id, tenantId, projectId, leaseToken: nativeJob.state.token,
    }, adapter);
    const request = { sandboxId: nativeJob.id, scope: cancelScope, source, limits: DEFAULT_SANDBOX_LIMITS };
    const native = createWorkspaceSandboxNativeAllocationStore(database, adapter);
    await native.beginCreate(request);
    await expect(native.beginCreate(request)).rejects.toThrow('create unavailable');
    await expect(native.beginRevoke(request)).rejects.toThrow('ambiguous');
    await expect(cancelWorkspaceSandboxTask(database, { ...owner, jobId: nativeJob.id })).resolves.toEqual({ state: 'cancelling' });
    await native.recordCreated(request, 'provider-generated-id');
    await expect(native.assertActive(request, 'provider-generated-id')).rejects.toThrow('not active');
    await expect(native.beginRevoke(request)).resolves.toEqual({ state: 'revoking', nativeId: 'provider-generated-id' });
    await expect(native.beginRevoke(request)).resolves.toEqual({ state: 'revoking', nativeId: 'provider-generated-id' });
    await expect(revokeWorkspaceSandboxDispatch(database, { jobId: nativeJob.id, tenantId, projectId, leaseToken: nativeJob.state.token }, adapter, signal)).rejects.toThrow('deletion fence');
    await expect(native.confirmDeleted(request, 'wrong-id')).rejects.toThrow('receipt mismatch');
    await native.confirmDeleted(request, 'provider-generated-id');
    await expect(native.beginRevoke(request)).resolves.toEqual({ state: 'revoked' });
    await expect(native.beginCreate(request)).rejects.toThrow('create unavailable');

    // A pre-create revocation is atomic and does not require a provider request.
    // Complete the journal using a provider fixture that consults the native store.
    await revokeWorkspaceSandboxDispatch(database, {
      jobId: nativeJob.id, tenantId, projectId, leaseToken: nativeJob.state.token,
    }, { ...adapter, revoke: async (candidate) => {
      if ((await native.beginRevoke(candidate)).state !== 'revoked') throw new Error('Still allocated');
    } }, signal);
    // A stale in-process handle can acknowledge a scrubbed terminal journal;
    // it cannot reopen or operate on the native allocation.
    await expect(native.beginRevoke(request)).resolves.toEqual({ state: 'revoked' });
    await expect(native.confirmDeleted(request, 'provider-generated-id')).resolves.toBeUndefined();
    await expect(native.assertActive(request, 'provider-generated-id')).rejects.toThrow('journal unavailable');
    const neverCreated = await enqueueWorkspaceSandboxTask(database, {
      scope: cancelScope, source, task: 'run', operationKey: '00000000-0000-4000-8000-000000000012',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const neverJob = await jobs.claim({ version: 1, jobId: neverCreated.jobId });
    if (!neverJob) throw new Error('Missing sealed fixture lease.');
    await recordWorkspaceSandboxDispatch(database, {
      jobId: neverJob.id, tenantId, projectId, leaseToken: neverJob.state.token,
    }, adapter);
    const neverRequest = { ...request, sandboxId: neverJob.id };
    await expect(native.beginRevoke(neverRequest)).resolves.toEqual({ state: 'revoked' });
    await expect(native.beginCreate(neverRequest)).rejects.toThrow('create unavailable');
    await revokeWorkspaceSandboxDispatch(database, {
      jobId: neverJob.id, tenantId, projectId, leaseToken: neverJob.state.token,
    }, { ...adapter, revoke: async (candidate) => {
      if ((await native.beginRevoke(candidate)).state !== 'revoked') throw new Error('Still allocated');
    } }, signal);

    await jobs.settle(neverJob.id, neverJob.state.token, 'unknown');
    const sealed = await pg.query('SELECT native_allocation FROM saas_template.workspace_sandbox_recoveries WHERE job_id = $1', [neverJob.id]);
    expect(sealed.rows[0]).toEqual({ native_allocation: { state: 'revoked', neverDispatched: true } });
    await expect(finalizeRecoveredWorkspaceSandboxTasks(database, signal)).resolves.toEqual({ sandboxFinalized: 2 });
    await expect(readWorkspaceSandboxTaskResult(database, { ...owner, jobId: neverJob.id })).resolves.toEqual({ state: 'failed', result: null, completedAt: null });

    const previewTask = await enqueueWorkspaceSandboxTask(database, {
      scope: cancelScope, source, task: 'preview', operationKey: '00000000-0000-4000-8000-000000000013',
      limits: DEFAULT_SANDBOX_LIMITS,
    }, async () => {});
    const previewJob = await jobs.claim({ version: 1, jobId: previewTask.jobId });
    if (!previewJob) throw new Error('Missing preview fixture lease.');
    const previewInput = { jobId: previewJob.id, tenantId, projectId, leaseToken: previewJob.state.token };
    await recordWorkspaceSandboxDispatch(database, previewInput, adapter);
    const previewRequest = { ...request, sandboxId: previewJob.id };
    await native.beginCreate(previewRequest);
    await native.recordCreated(previewRequest, 'preview-native');
    const previews = createWorkspaceSandboxPreviewStore(database);
    const previewScope = { ...cancelScope, sessionId: previewJob.id };
    const expiresAt = await previews.publish({ ...previewScope, leaseToken: previewJob.state.token,
      provider: adapter.provider, providerVersion: adapter.version, port: 3000, expiresAt: Date.now() + 60_000 });
    await expect(previews.findLease({ ...previewScope, userId: 'wrong-user' })).resolves.toBeNull();
    const lease = await previews.findLease(previewScope);
    expect(lease).toMatchObject({ sessionId: previewJob.id, expiresAt, port: 3000 });
    if (!lease) throw new Error('Missing preview lease.');
    expect(await previews.resolveIngress(lease)).toEqual({ nativeId: 'preview-native', port: 3000 });
    const ticket = await previews.issueTicket(previewScope);
    if (!ticket) throw new Error('Missing preview ticket.');
    await expect(previews.exchange(neverJob.id, ticket.code)).resolves.toBeNull();
    const grant = await previews.exchange(previewJob.id, ticket.code);
    if (!grant) throw new Error('Missing preview exchange receipt.');
    await expect(previews.exchange(previewJob.id, ticket.code)).resolves.toBeNull();
    await expect(previews.authenticate(previewJob.id, grant.credential)).resolves.toEqual(cancelScope);
    const stored = await pg.query('SELECT preview FROM saas_template.workspace_sandbox_recoveries WHERE job_id = $1', [previewJob.id]);
    expect(JSON.stringify(stored.rows)).not.toContain(grant.credential);
    expect(JSON.stringify(stored.rows)).not.toContain(ticket.code);
    await expect(native.confirmDeleted(previewRequest, 'preview-native')).rejects.toThrow('receipt mismatch');
    await expect(native.beginRevoke(previewRequest)).resolves.toEqual({ state: 'revoking', nativeId: 'preview-native' });
    await expect(native.assertActive(previewRequest, 'preview-native')).rejects.toThrow('not active');
    await expect(previews.authenticate(previewJob.id, grant.credential)).resolves.toBeNull();
    await expect(cancelWorkspaceSandboxTask(database, { ...owner, jobId: previewJob.id })).resolves.toEqual({ state: 'cancelling' });
    await expect(previews.authenticate(previewJob.id, grant.credential)).resolves.toBeNull();
    await expect(previews.resolveIngress(lease)).resolves.toBeNull();
    await expect(previews.issueTicket(previewScope)).resolves.toBeNull();
    await revokeWorkspaceSandboxDispatch(database, previewInput, { ...adapter, revoke: async (candidate) => {
      const target = await native.beginRevoke(candidate);
      if (target.state === 'revoking') await native.confirmDeleted(candidate, target.nativeId);
    } }, signal);
    const scrubbed = await pg.query('SELECT preview, active_user_id FROM saas_template.workspace_sandbox_recoveries WHERE job_id = $1', [previewJob.id]);
    expect(scrubbed.rows[0]).toEqual({ preview: null, active_user_id: null });
  } finally {
    await pg.close();
  }
});
