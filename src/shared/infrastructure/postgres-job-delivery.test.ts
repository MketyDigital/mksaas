/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

import { createArtifactVerificationHandlers, createArtifactVerificationRequest } from './artifact-verification-job';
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
    await pg.exec(readFileSync('src/shared/db/migrations/0054_shared_gpu_slots.sql', 'utf8'));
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

    const verify = jest.fn().mockResolvedValue(undefined);
    const verificationHandlers = createArtifactVerificationHandlers({ verify });
    const routes = new Set(verificationHandlers.keys());
    const unrouted = await repository.submit({ ...request, idempotencyKey: 'unrouted' });
    for (const product of ['ai-workspace', 'studio', 'factsport-tv'] as const) {
      const scope = { ...request.scope, product };
      const artifact = {
        revision: { ...scope, artifactId: tenantId, revisionId: projectId },
        storage: 'azure-blob' as const,
        contentType: 'audio/wav',
        byteLength: 5,
        sha256: manifest.artifacts[0].sha256,
      };
      const input = await createArtifactVerificationRequest(scope, artifact, 'verify');
      const submitted = await repository.submit(input);
      expect((await repository.submit(input)).id).toBe(submitted.id);
      expect(await repository.claim({ version: 1, jobId: submitted.id }, new Set(['studio:unrelated']))).toBeNull();
      const enqueue = jest.fn().mockResolvedValue(undefined);
      expect(await repository.relay({ enqueue }, 20, routes)).toEqual({ attempted: 1, sent: 1 });
      const verificationWorker = createJobConsumer({
        ...repository, claim: (message) => repository.claim(message, routes),
      }, verificationHandlers, { findReady: jest.fn().mockResolvedValue(artifact) });
      const delivery = enqueue.mock.calls[0][0];
      await expect(verificationWorker(delivery, signal)).resolves.toBe('completed');
      await expect(verificationWorker(delivery, signal)).resolves.toBe('already-handled');
      expect(verify).toHaveBeenLastCalledWith(artifact, expect.any(AbortSignal));
    }
    expect(verify).toHaveBeenCalledTimes(3);
    expect((await repository.submit({ ...request, idempotencyKey: 'unrouted' })).state.status).toBe('queued');
    expect(await repository.claim({ version: 1, jobId: unrouted.id }, routes)).toBeNull();
  } finally {
    await pg.close();
  }
});

it('keeps global GPU reservations through expiry and requires the holder token to release them', async () => {
  const pg = new PGlite();
  const tenantId = '00000000-0000-4000-8000-000000000001';
  const projectId = '00000000-0000-4000-8000-000000000002';
  try {
    await pg.exec(`CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL, UNIQUE (tenant_id, id));
      INSERT INTO saas_template.projects VALUES ('${projectId}', '${tenantId}');`);
    for (const migration of ['0052_shared_job_delivery', '0053_shared_job_inputs', '0054_shared_gpu_slots']) {
      await pg.exec(readFileSync(`src/shared/db/migrations/${migration}.sql`, 'utf8'));
    }
    const db = drizzle(pg) as unknown as Database;
    const policy = { maxAttempts: 2, leaseMs: 60_000, retryDelayMs: 1000 };
    const repository = createPostgresJobDelivery(db, policy);
    const optionalT4 = createPostgresJobDelivery(db, policy, { allowT4: true });
    async function claim(product: 'studio' | 'factsport-tv', idempotencyKey: string) {
      const job = await repository.submit({
        scope: { tenantId, projectId, product },
        idempotencyKey,
        operation: 'render',
        requestSha256: 'a'.repeat(64),
      });
      const leased = await repository.claim({ version: 1, jobId: job.id });
      if (!leased) throw new Error('Missing fixture lease.');
      return leased;
    }
    const first = await claim('studio', 'first');
    const firstScope = { tenantId, projectId, product: 'studio' as const };
    const second = await claim('factsport-tv', 'second');
    await expect(repository.reserveGpu(first.id, first.state.token, 't4')).rejects.toThrow('disabled');
    expect(
      await Promise.all([
        repository.reserveGpu(first.id, first.state.token, 'a100'),
        repository.reserveGpu(second.id, second.state.token, 'a100'),
      ]),
    ).toEqual(['reserved', 'unavailable']);
    expect(await repository.reserveGpu(first.id, first.state.token, 'a100')).toBe('already-held');
    expect(await optionalT4.reserveGpu(first.id, first.state.token, 't4')).toBe('already-held');
    expect(await repository.releaseReconciledGpu(first.id, first.state.token)).toBe(false);
    expect(await repository.finalizeReconciledJob(firstScope, first.id, first.state.token, 'failed')).toBeNull();
    await pg.query(
      `UPDATE saas_template.shared_jobs SET lease_until = now() - interval '1 minute',
      state = jsonb_set(state, '{expiresAt}', '0') WHERE id = $1`,
      [first.id],
    );
    expect(await repository.reconcileExpired()).toBe(1);
    expect(await repository.reserveGpu(second.id, second.state.token, 'a100')).toBe('unavailable');
    expect(await repository.releaseReconciledGpu(first.id, second.state.token)).toBe(false);
    expect(await repository.finalizeReconciledJob(firstScope, first.id, second.state.token, 'failed')).toBeNull();
    expect(await repository.finalizeReconciledJob(second, first.id, first.state.token, 'failed')).toBeNull();
    expect((await repository.finalizeReconciledJob(firstScope, first.id, first.state.token, 'failed'))?.state).toEqual({
      status: 'failed',
      attempts: 1,
    });
    expect(await repository.finalizeReconciledJob(firstScope, first.id, first.state.token, 'completed')).toBeNull();
    expect(await repository.reserveGpu(second.id, second.state.token, 'a100')).toBe('reserved');
    await repository.settle(second.id, second.state.token, 'completed');
    const third = await claim('studio', 'third');
    expect(await repository.reserveGpu(third.id, third.state.token, 'a100')).toBe('reserved');

    const waiting = await repository.submit({
      scope: { tenantId, projectId, product: 'studio' },
      idempotencyKey: 'consumer-gpu',
      operation: 'render',
      requestSha256: 'a'.repeat(64),
    });
    const execute = jest.fn().mockRejectedValue(new Error('Provider outcome unknown'));
    const consume = createJobConsumer(repository, new Map([['studio:render', { accelerator: 'a100', execute }]]));
    const signal = new AbortController().signal;
    const delivery = { version: 1, jobId: waiting.id };
    expect(await consume(delivery, signal)).toBe('queued');
    expect(execute).not.toHaveBeenCalled();

    await repository.settle(third.id, third.state.token, 'completed');
    await pg.query(
      `UPDATE saas_template.shared_jobs SET delivery_at = now(), state = jsonb_set(state, '{availableAt}', '0') WHERE id = $1`,
      [waiting.id],
    );
    expect(await consume(delivery, signal)).toBe('reconcile');
    expect(execute).toHaveBeenCalledTimes(1);
    const contender = await claim('factsport-tv', 'contender');
    expect(await repository.reserveGpu(contender.id, contender.state.token, 'a100')).toBe('unavailable');
  } finally {
    await pg.close();
  }
});
