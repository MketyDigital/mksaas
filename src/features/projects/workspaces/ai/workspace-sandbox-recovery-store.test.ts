/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';
import { DEFAULT_SANDBOX_LIMITS } from '@/shared/sandbox/contracts';

import { recordWorkspaceSandboxDispatch, recoverWorkspaceSandboxDispatches } from './workspace-sandbox-recovery-store';
import { enqueueWorkspaceSandboxTask } from './workspace-sandbox-task-plan-store';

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
    for (const file of ['0052_shared_job_delivery', '0053_shared_job_inputs', '0084_workspace_sandbox_task_plans', '0085_workspace_sandbox_recoveries']) {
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
    await jobs.settle(job.id, job.state.token, 'unknown');
    // The journal must still be usable after the originating user is deleted.
    await pg.exec("DELETE FROM saas_template.users WHERE id = 'user-fixture'");
    await expect(recoverWorkspaceSandboxDispatches(database, { ...adapter, version: 'v2' }, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 0 });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 1 });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 1, sandboxHeld: 0 });
    expect(revoke).toHaveBeenCalledTimes(2);
    expect(revoke.mock.calls[1][0]).toMatchObject({ sandboxId: job.id, scope });
    await expect(recoverWorkspaceSandboxDispatches(database, adapter, signal)).resolves.toEqual({ sandboxRevoked: 0, sandboxHeld: 0 });
    const journal = await pg.query('SELECT plan, revoked_at FROM saas_template.workspace_sandbox_recoveries');
    expect(journal.rows[0]).toMatchObject({ plan: null, revoked_at: expect.anything() });
    const state = await pg.query("SELECT state->>'status' AS status FROM saas_template.shared_jobs");
    expect(state.rows[0]).toMatchObject({ status: 'reconcile' });
  } finally {
    await pg.close();
  }
});
