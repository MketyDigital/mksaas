/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

import { prepareStudioCpuProbePlan, readStudioCpuProbeResult } from './studio-cpu-probe-plan-store';
import { prepareStudioCpuRenderPlan, readStudioCpuRenderResult } from './studio-cpu-render-plan-store';

test('CPU probe and render result queries isolate agreements sharing a tenant and project', async () => {
  const pg = new PGlite();
  const tenantId = '11111111-1111-4111-8111-111111111111';
  const projectId = '22222222-2222-4222-8222-222222222222';
  const contractId = '33333333-3333-4333-8333-333333333333';
  const otherContractId = '99999999-9999-4999-8999-999999999999';
  const source = { artifactId: '44444444-4444-4444-8444-444444444444',
    revisionId: '55555555-5555-4555-8555-555555555555', rightsDecisionId: '66666666-6666-4666-8666-666666666666',
    sha256: 'a'.repeat(64) };
  const scope = { tenantId, projectId, contractId };
  try {
    await pg.exec(`CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      CREATE TABLE saas_template.product_contracts (id uuid PRIMARY KEY);
      INSERT INTO saas_template.projects VALUES ('${projectId}', '${tenantId}');
      INSERT INTO saas_template.product_contracts VALUES ('${contractId}'), ('${otherContractId}');`);
    for (const file of ['0052_shared_job_delivery', '0053_shared_job_inputs', '0082_studio_cpu_probe_plans', '0083_studio_cpu_render_plans', '0097_studio_export_lifecycle']) {
      const migration = readFileSync('src/shared/db/migrations/' + file + '.sql', 'utf8');
      // This focused fixture has no artifact table. Apply the current render
      // schema addition; the full migration has its own baseline verification.
      await pg.exec(file.startsWith('0097') ? migration.split('--> statement-breakpoint')[0] : migration);
    }
    const database = drizzle(pg) as unknown as Database;
    const probe = await prepareStudioCpuProbePlan({ ...scope, source: { ...source,
      termsSha256: 'b'.repeat(64), byteLength: 128, contentType: 'video/mp4' } });
    const render = await prepareStudioCpuRenderPlan({ ...scope, request: { operation: 'trim',
      source: { ...source, durationMs: 2000 }, startMs: 250, endMs: 1250 } });
    const cases = [
      { prepared: probe, table: 'studio_cpu_probe_plans', jobId: '77777777-7777-4777-8777-777777777777',
        read: readStudioCpuProbeResult, result: { durationMs: 2000, preset: 'standard-video', version: 'cpu-probe-v1' } },
      { prepared: render, table: 'studio_cpu_render_plans', jobId: '88888888-8888-4888-8888-888888888888',
        read: readStudioCpuRenderResult, result: { artifactId: source.artifactId, status: 'rights-review-required',
          sha256: 'c'.repeat(64), contentType: 'video/mp4', durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu' } },
    ];
    for (const { prepared, table, jobId, read, result } of cases) {
      await pg.query('INSERT INTO saas_template.shared_jobs (id, tenant_id, project_id, product, operation, idempotency_key, request_sha256, inputs, state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb)',
        [jobId, tenantId, projectId, 'studio', prepared.admission.operation, prepared.admission.idempotencyKey,
          prepared.requestSha256, JSON.stringify(prepared.inputs), JSON.stringify({ status: 'queued', attempts: 0, availableAt: 0 })]);
      await pg.query(`INSERT INTO saas_template.${table} (job_id, contract_id, plan_sha256, plan) VALUES ($1,$2,$3,$4::jsonb)`,
        [jobId, contractId, prepared.planSha256, JSON.stringify(prepared.plan)]);
      const own = { ...scope, jobId };
      const other = { ...own, contractId: otherContractId };
      await expect(read(database, own)).resolves.toEqual({ state: 'pending' });
      await expect(read(database, other)).resolves.toBeNull();
      await pg.query("UPDATE saas_template.shared_jobs SET state = $2::jsonb WHERE id = $1",
        [jobId, JSON.stringify({ status: 'failed', attempts: 1 })]);
      await expect(read(database, own)).resolves.toEqual({ state: 'failed' });
      await expect(read(database, other)).resolves.toBeNull();
      await pg.query("UPDATE saas_template.shared_jobs SET state = $2::jsonb WHERE id = $1",
        [jobId, JSON.stringify({ status: 'completed', attempts: 1 })]);
      await pg.query(`UPDATE saas_template.${table} SET result = $2::jsonb, completed_at = now() WHERE job_id = $1`,
        [jobId, JSON.stringify(result)]);
      await expect(read(database, own)).resolves.toMatchObject({ state: 'completed' });
      await expect(read(database, other)).resolves.toBeNull();
    }
  } finally {
    await pg.close();
  }
}, 30_000);
