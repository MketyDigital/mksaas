/** @jest-environment node */
import { readFileSync } from 'node:fs';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';
import { createWorkspaceBuilderStore } from './workspace-builder-store';

it('persists immutable private revisions and rejects stale or concurrent edits', async () => {
  const fixture = await enterprisePostgres();
  try {
    const { client, database } = fixture;
    const tenantId = crypto.randomUUID(), projectId = crypto.randomUUID(), otherProject = crypto.randomUUID();
    await client.exec(`
      CREATE TABLE saas_template.users (id text PRIMARY KEY);
      CREATE TABLE saas_template.projects (tenant_id uuid NOT NULL, id uuid PRIMARY KEY, UNIQUE (tenant_id, id));
      INSERT INTO saas_template.users VALUES ('owner'), ('other');
      INSERT INTO saas_template.projects VALUES ('${tenantId}', '${projectId}'), ('${tenantId}', '${otherProject}');
    `);
    await client.exec(readFileSync('src/shared/db/migrations/0080_workspace_builder_revisions.sql', 'utf8'));
    const scope = { tenantId, projectId, userId: 'owner' };
    const owner = createWorkspaceBuilderStore(database, scope);
    const initial = await owner.create([{ path: 'index.html', content: 'initial' }]);
    await expect(owner.create(initial.manifest.files)).rejects.toThrow('Stale');
    const patch = (after: string) => owner.patch(initial.id, initial.sha256, [{ path: 'index.html', before: 'initial', after }]);
    const results = await Promise.allSettled([patch('one'), patch('two')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const head = await createWorkspaceBuilderStore(database, scope).head();
    expect(head?.ordinal).toBe(2);
    expect((await owner.read(initial.id))?.manifest.files).toEqual(initial.manifest.files);
    await expect(patch('late')).rejects.toThrow('Stale');
    expect((await owner.list()).map((r) => r.ordinal)).toEqual([2, 1]);
    for (const other of [{ ...scope, userId: 'other' }, { ...scope, projectId: otherProject }, { ...scope, tenantId: crypto.randomUUID() }]) {
      const isolated = createWorkspaceBuilderStore(database, other);
      expect(await isolated.head()).toBeNull();
      expect(await isolated.read(initial.id)).toBeNull();
      expect(await isolated.list()).toEqual([]);
      await expect(isolated.patch(initial.id, initial.sha256, [])).rejects.toThrow('Stale');
    }
    await client.exec(`UPDATE saas_template.workspace_builder_revisions SET sha256 = repeat('0',64) WHERE id = '${initial.id}'`);
    await expect(owner.read(initial.id)).rejects.toThrow('integrity');
  } finally { await fixture.client.close(); }
});
