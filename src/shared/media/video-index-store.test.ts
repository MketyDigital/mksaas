/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';
import { indexCacheKey } from './video-index-lifecycle';
import { createVideoIndexStore } from './video-index-store';

it('durably claims once and rejects stale and cross-scope transitions', async () => {
  const fixture = await enterprisePostgres();
  try {
    const { database, client } = fixture;
    const tenantId = crypto.randomUUID(), projectId = crypto.randomUUID();
    await client.exec(`CREATE TABLE saas_template.projects (tenant_id uuid NOT NULL, id uuid PRIMARY KEY, UNIQUE(tenant_id,id)); INSERT INTO saas_template.projects VALUES ('${tenantId}','${projectId}');`);
    await client.exec(readFileSync('src/shared/db/migrations/0081_video_index_cache.sql','utf8'));
    const scope = { product: 'studio', tenantId, projectId, contractId: crypto.randomUUID(), artifactId: crypto.randomUUID(), revisionId: crypto.randomUUID(), rightsDecisionId: crypto.randomUUID(), sourceSha256: 'a'.repeat(64), sourceDurationMs: 1000, preset: 'standard-video', version: 'v1' };
    const store = await createVideoIndexStore(database, scope), key = await indexCacheKey(scope);
    expect((await Promise.all([store.claim(key), store.claim(key)])).filter(Boolean)).toHaveLength(1);
    await store.transition(key, { state: 'dispatching' }, { state: 'pending', providerId: 'video1' });
    expect(await (await createVideoIndexStore(database, scope)).read(key)).toEqual({ state: 'pending', providerId: 'video1' });
    await expect(store.transition(key, { state: 'dispatching' }, { state: 'reconcile' })).rejects.toThrow('Stale');
    const other = await createVideoIndexStore(database, { ...scope, contractId: crypto.randomUUID() });
    await expect(other.read(key)).rejects.toThrow('scope mismatch');
  } finally { await fixture.client.close(); }
});
