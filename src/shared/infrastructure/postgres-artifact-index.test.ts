/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

import { createAzureBlobArtifactContent } from './azure-blob-artifact-content';
import { createPostgresArtifactIndex } from './postgres-artifact-index';
import { createPrivateArtifactUploads } from './private-artifact-uploads';

const signal = new AbortController().signal;
const scope = {
  product: 'studio' as const,
  tenantId: '00000000-0000-4000-8000-000000000001',
  projectId: '00000000-0000-4000-8000-000000000002',
  idempotencyKey: 'render-1',
};
const metadata = { storage: 'azure-blob' as const, sha256: 'a'.repeat(64), byteLength: 5, contentType: 'audio/wav' };

it('preserves one private revision across retries and exposes it only after verification', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
      INSERT INTO saas_template.projects VALUES ('${scope.projectId}', '${scope.tenantId}');
    `);
    await pg.exec(readFileSync('src/shared/db/migrations/0051_private_artifact_index.sql', 'utf8'));
    await pg.exec(readFileSync('src/shared/db/migrations/0064_private_artifact_retirement.sql', 'utf8'));
    const index = createPostgresArtifactIndex(drizzle(pg) as unknown as Database);
    const [first, retry] = await Promise.all([
      index.reserveOutput(scope, metadata, signal),
      index.reserveOutput(scope, { ...metadata, storage: 'cloudflare-r2' }, signal),
    ]);
    expect(first).toEqual(retry);
    expect(first.storage).toBe('azure-blob');
    expect(await index.findReady(scope, first.revision.artifactId, signal)).toBeNull();
    await expect(index.markReady({ ...first, sha256: 'b'.repeat(64) }, signal)).rejects.toThrow('unavailable');
    expect(await index.findReadyByRequest(scope, scope.idempotencyKey, signal)).toBeNull();
    await index.markReady(first, signal);
    await index.markReady(first, signal);
    expect(await index.findReadyByRequest(scope, scope.idempotencyKey, signal)).toEqual(first);
    expect(await index.findReadyByRequest({ ...scope, product: 'ai-workspace' }, scope.idempotencyKey, signal)).toBeNull();
    expect(await index.findReady(scope, first.revision.artifactId, signal)).toEqual(first);
    expect(await index.findReady({ ...scope, product: 'ai-workspace' }, first.revision.artifactId, signal)).toBeNull();
    await expect(index.reserveOutput(scope, { ...metadata, byteLength: 6 }, signal)).rejects.toThrow('conflicts');
    await expect(
      index.reserveOutput({ ...scope, tenantId: '00000000-0000-4000-8000-000000000003' }, metadata, signal),
    ).rejects.toThrow();
  } finally {
    await pg.close();
  }
});

it('finalizes client uploads only after verified bytes, without exposing server reservations', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
      INSERT INTO saas_template.projects VALUES ('${scope.projectId}', '${scope.tenantId}');
    `);
    await pg.exec(readFileSync('src/shared/db/migrations/0051_private_artifact_index.sql', 'utf8'));
    await pg.exec(readFileSync('src/shared/db/migrations/0064_private_artifact_retirement.sql', 'utf8'));
    const index = createPostgresArtifactIndex(drizzle(pg) as unknown as Database);
    const server = await index.reserveOutput(scope, metadata, signal);
    const audio = new TextEncoder().encode('hello');
    const read = jest.fn().mockResolvedValue(audio.buffer);
    const signUpload = jest.fn().mockResolvedValue({
      url: 'https://fixture.example.test/upload',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      requiredHeaders: { 'If-None-Match': '*' },
    });
    const uploads = createPrivateArtifactUploads({
      index,
      active: 'cloudflare-r2',
      stores: new Map([['cloudflare-r2', { provider: 'cloudflare-r2', read, putIfAbsent: jest.fn() }]]),
      signers: new Map([['cloudflare-r2', { provider: 'cloudflare-r2', signUpload }]]),
    });
    const expected = { ...metadata, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824' };
    const first = await uploads.reserve(scope, expected, 60, signal);
    const retry = await uploads.reserve(scope, expected, 60, signal);
    expect(first.artifactId).toBe(retry.artifactId);
    expect(first.artifactId).not.toBe(server.revision.artifactId);
    await expect(index.findReady(scope, first.artifactId, signal)).resolves.toBeNull();
    await expect(uploads.finalize(scope, server.revision.artifactId, signal)).rejects.toThrow('unavailable');
    await expect(uploads.finalize({ ...scope, product: 'ai-workspace' }, first.artifactId, signal)).rejects.toThrow(
      'unavailable',
    );
    read.mockResolvedValueOnce(new TextEncoder().encode('hallo').buffer);
    await expect(uploads.finalize(scope, first.artifactId, signal)).rejects.toThrow('checksum');
    await expect(index.findReady(scope, first.artifactId, signal)).resolves.toBeNull();
    await expect(uploads.finalize(scope, first.artifactId, signal)).resolves.toEqual({ artifactId: first.artifactId });
    await expect(index.findReady(scope, first.artifactId, signal)).resolves.toMatchObject({ sha256: expected.sha256 });
  } finally {
    await pg.close();
  }
});

it('bounds and verifies a server upload before writing, and verifies the pinned Azure object before publishing it', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
      INSERT INTO saas_template.projects VALUES ('${scope.projectId}', '${scope.tenantId}');
    `);
    await pg.exec(readFileSync('src/shared/db/migrations/0051_private_artifact_index.sql', 'utf8'));
    await pg.exec(readFileSync('src/shared/db/migrations/0064_private_artifact_retirement.sql', 'utf8'));
    const index = createPostgresArtifactIndex(drizzle(pg) as unknown as Database);
    const expected = {
      byteLength: 5,
      contentType: 'audio/wav',
      sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
    };
    const fetcher = jest
      .fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response(null, { status: 201 }))
      .mockResolvedValueOnce(new Response('hallo'))
      .mockResolvedValueOnce(new Response(null, { status: 412 }))
      .mockResolvedValueOnce(new Response('hello'));
    const azure = createAzureBlobArtifactContent({
      account: 'fixtureaccount',
      container: 'private-media',
      getStorageToken: async () => 'fixture',
      fetcher,
    });
    const uploads = createPrivateArtifactUploads({
      index,
      stores: new Map([[azure.provider, azure]]),
      active: azure.provider,
      signers: new Map(),
    });
    const body = (text: string) => new Response(text).body!;
    await expect(uploads.uploadThroughServer(scope, expected, body('hello!'), signal)).rejects.toThrow('read limit');
    await expect(uploads.uploadThroughServer(scope, expected, body('hell'), signal)).rejects.toThrow('size mismatch');
    await expect(uploads.uploadThroughServer(scope, expected, body('hallo'), signal)).rejects.toThrow('checksum');
    expect(fetcher).not.toHaveBeenCalled();
    await expect(uploads.uploadThroughServer(scope, expected, body('hello'), signal)).rejects.toThrow('checksum');
    const path = new URL(String(fetcher.mock.calls[0][0])).pathname;
    const artifactId = path.split('/').at(-2)!;
    expect(await index.findReady(scope, artifactId, signal)).toBeNull();
    await expect(uploads.uploadThroughServer(scope, expected, body('hello'), signal)).resolves.toEqual({ artifactId });
    expect(await index.findReady(scope, artifactId, signal)).toMatchObject({
      storage: 'azure-blob',
      sha256: expected.sha256,
    });
    expect(fetcher.mock.calls[2][0]).toEqual(fetcher.mock.calls[0][0]);
    expect(fetcher.mock.calls[2][1]).toMatchObject({ method: 'PUT', headers: { 'If-None-Match': '*' } });
  } finally {
    await pg.close();
  }
});

it('preserves an existing verified revision across the additive retirement migration and prevents resurrection', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      CREATE SCHEMA saas_template;
      CREATE TABLE saas_template.projects (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);
      INSERT INTO saas_template.projects VALUES ('${scope.projectId}', '${scope.tenantId}');
    `);
    await pg.exec(readFileSync('src/shared/db/migrations/0051_private_artifact_index.sql', 'utf8'));
    const artifactId = '00000000-0000-4000-8000-000000000004';
    const revisionId = '00000000-0000-4000-8000-000000000005';
    await pg.query(`INSERT INTO saas_template.private_artifact_revisions
      (artifact_id, revision_id, tenant_id, project_id, product, idempotency_key, storage, sha256, byte_length, content_type, ready_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())`, [artifactId, revisionId, scope.tenantId, scope.projectId,
      scope.product, scope.idempotencyKey, metadata.storage, metadata.sha256, metadata.byteLength, metadata.contentType]);
    await pg.exec(readFileSync('src/shared/db/migrations/0064_private_artifact_retirement.sql', 'utf8'));
    const index = createPostgresArtifactIndex(drizzle(pg) as unknown as Database);
    const artifact = await index.findReady(scope, artifactId, signal);
    expect(artifact).toEqual({ revision: { product: scope.product, tenantId: scope.tenantId, projectId: scope.projectId,
      artifactId, revisionId }, ...metadata });
    await expect(index.reserveOutput(scope, metadata, signal)).resolves.toEqual(artifact);
    await pg.query('UPDATE saas_template.private_artifact_revisions SET retired_at = now(), ready_at = NULL WHERE artifact_id = $1', [artifactId]);
    await expect(index.findReady(scope, artifactId, signal)).resolves.toBeNull();
    await expect(index.findReadyByRequest(scope, scope.idempotencyKey, signal)).resolves.toBeNull();
    await expect(index.markReady(artifact!, signal)).rejects.toThrow('unavailable');
    await expect(index.reserveOutput(scope, metadata, signal)).rejects.toThrow('conflicts');
  } finally {
    await pg.close();
  }
});
