/** @jest-environment node */

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { readFileSync } from 'node:fs';

import type { Database } from '@/shared/db';

import { createPostgresArtifactIndex } from './postgres-artifact-index';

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
