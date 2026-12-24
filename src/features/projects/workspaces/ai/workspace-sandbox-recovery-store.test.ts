/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { DEFAULT_SANDBOX_LIMITS } from '@/shared/sandbox/contracts';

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
    for (const file of ['0052_shared_job_delivery', '0053_shared_job_inputs', '0054_shared_gpu_slots', '0084_workspace_sandbox_task_plans', '0085_workspace_sandbox_recoveries', '0086_workspace_sandbox_cancellation']) {
      await pg.exec(readFileSync('src/shared/db/migrations/' + file + '.sql', 'utf8'));
    }
    const database = drizzle(pg) as unknown as Database;
    const scope = { product: 'ai-workspace' as const, tenantId, projectId, userId: 'user-fixture' };
    const source = { revision: { product: scope.product, tenantId, projectId,
      artifactId: '00000000-0000-4000-8000-000000000003', revisionId: '00000000-0000-4000-8000-000000000004' },
      sha256: 'a'.repeat(64), storage: 'azure-blob', contentType: 'application/zip', byteLength: 1 };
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
  } finally {
    await pg.close();
  }
});
