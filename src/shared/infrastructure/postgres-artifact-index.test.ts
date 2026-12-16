/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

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
    const index = createPostgresArtifactIndex(drizzle(pg) as unknown as Database);
    const [first, retry] = await Promise.all([
      index.reserveOutput(scope, metadata, signal),
      index.reserveOutput(scope, { ...metadata, storage: 'cloudflare-r2' }, signal),
    ]);
    expect(first).toEqual(retry);
    expect(first.storage).toBe('azure-blob');
    expect(await index.findReady(scope, first.revision.artifactId, signal)).toBeNull();
    await expect(index.markReady({ ...first, sha256: 'b'.repeat(64) }, signal)).rejects.toThrow('unavailable');
    await index.markReady(first, signal);
    await index.markReady(first, signal);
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
