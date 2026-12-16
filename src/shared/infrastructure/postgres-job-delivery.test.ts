/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

import { createAzureJobDelivery } from './azure-job-delivery';
import { createJobConsumer } from './job-consumer';
import { type JobInputs, jobInputsDigest } from './job-inputs';
import { createPostgresJobDelivery } from './postgres-job-delivery';

it('durably relays lookup keys, rejects duplicate claims and recovers expired leases without dispatch', async () => {
  const pg = new PGlite();
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const projectId = '00000000-0000-4000-8000-000000000002';
  try {
    await pg.exec(`CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      INSERT INTO saas_template.projects VALUES ('${projectId}', '${tenantId}');`);
    await pg.exec(readFileSync('src/shared/db/migrations/0052_shared_job_delivery.sql', 'utf8'));
    await pg.exec(readFileSync('src/shared/db/migrations/0053_shared_job_inputs.sql', 'utf8'));
    const repository = createPostgresJobDelivery(drizzle(pg) as unknown as Database, {
      maxAttempts: 2,
      leaseMs: 60_000,
      retryDelayMs: 1000,
    });
    const request = {
      scope: { tenantId, projectId, product: 'studio' as const },
      operation: 'render',
      idempotencyKey: 'fixture',
      requestSha256: 'a'.repeat(64),
    };
    const job = await repository.submit(request);
    expect((await repository.submit(request)).id).toBe(job.id);
    await expect(repository.submit({ ...request, requestSha256: 'b'.repeat(64) })).rejects.toThrow('conflicts');

    const fetcher = jest
      .fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    const queue = createAzureJobDelivery({
      account: 'fixtureaccount',
      queue: 'private-jobs',
      getStorageToken: async () => 'fixture',
      fetcher,
    });
    expect(await repository.relay(queue)).toEqual({ sent: 0, attempted: 1 });
    expect(await repository.relay(queue)).toEqual({ sent: 0, attempted: 0 });
    await pg.exec("UPDATE saas_template.shared_jobs SET delivery_at = now() - interval '1 minute'");
    expect(await repository.relay(queue)).toEqual({ sent: 1, attempted: 1 });
    const wire = String(fetcher.mock.calls[1][1]?.body);
    expect(JSON.parse(atob(wire.split('<MessageText>')[1].split('</MessageText>')[0]))).toEqual({
      version: 1,
      jobId: job.id,
    });

    const message = { version: 1, jobId: job.id };
    const [first, duplicate] = await Promise.all([repository.claim(message), repository.claim(message)]);
    expect([first, duplicate].filter(Boolean)).toHaveLength(1);
    const leased = (first ?? duplicate)!;
    expect(await repository.settle(job.id, 'stale', 'completed')).toBeNull();
    expect((await repository.settle(job.id, leased.state.token, 'not-dispatched'))?.state.status).toBe('queued');
    expect(await repository.claim(message)).toBeNull();
    await pg.exec(`UPDATE saas_template.shared_jobs SET delivery_at = now() - interval '1 minute',
      state = jsonb_set(state, '{availableAt}', '0')`);
    const second = await repository.claim(message);
    expect(second?.state.attempts).toBe(2);
    await pg.exec(`UPDATE saas_template.shared_jobs SET lease_until = now() - interval '1 minute',
      state = jsonb_set(state, '{expiresAt}', '0')`);
    expect(await repository.reconcileExpired()).toBe(1);
    expect(await repository.claim(message)).toBeNull();
    expect((await repository.submit(request)).state.status).toBe('reconcile');

    const manifest: JobInputs = {
      version: 1,
      artifacts: [
        {
          role: 'source',
          artifactId: tenantId,
          revisionId: projectId,
          sha256: 'c'.repeat(64),
        },
      ],
    };
    const withInputs = {
      ...request,
      idempotencyKey: 'pinned',
      inputs: manifest,
      requestSha256: await jobInputsDigest(manifest),
    };
    await expect(repository.submit({ ...withInputs, requestSha256: request.requestSha256 })).rejects.toThrow('digest');
    const pinned = await repository.submit(withInputs);
    expect(pinned.inputs).toEqual(manifest);
    const execute = jest.fn().mockResolvedValue('completed');
    const handlers = new Map([['studio:render', execute]]);
    const findReady = jest.fn().mockResolvedValue({
      revision: { ...request.scope, artifactId: tenantId, revisionId: projectId },
      sha256: manifest.artifacts[0].sha256,
      storage: 'azure-blob',
      contentType: 'audio/wav',
      byteLength: 5,
    });
    const consume = createJobConsumer(repository, handlers, { findReady });
    const signal = new AbortController().signal;
    await expect(consume({ version: 1, jobId: pinned.id }, signal)).resolves.toBe('completed');
    expect(execute.mock.calls[0][2].get('source')).toMatchObject({ sha256: manifest.artifacts[0].sha256 });

    const mismatched = await repository.submit({ ...withInputs, idempotencyKey: 'mismatch' });
    findReady.mockResolvedValueOnce({
      revision: { ...request.scope, artifactId: tenantId, revisionId: tenantId },
      sha256: manifest.artifacts[0].sha256,
    });
    await expect(consume({ version: 1, jobId: mismatched.id }, signal)).resolves.toBe('reconcile');
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    await pg.close();
  }
});
