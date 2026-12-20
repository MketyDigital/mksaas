/** @jest-environment node */
import { readFileSync } from 'node:fs';

import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioBriefStore, reviewStudioBrief } from './studio-briefs';

it('accepts private duplicate-safe briefs without provisioning or sharing them across identities', async () => {
  const fixture = await enterprisePostgres();
  try {
    const { database, client } = fixture;
    await client.exec("CREATE TABLE saas_template.users (id text PRIMARY KEY); INSERT INTO saas_template.users VALUES ('owner'), ('other')");
    await client.exec(readFileSync('src/shared/db/migrations/0072_studio_briefs.sql', 'utf8'));
    const owner = createStudioBriefStore(database, 'owner');
    const other = createStudioBriefStore(database, 'other');
    const input = { requestKey: crypto.randomUUID(), title: 'Fixture', summary: 'Private production request', deliverables: 'Draft', timeline: 'Next month' };
    const results = await Promise.all([owner.submit(input), owner.submit(input)]);
    expect(results[0].id).toBe(results[1].id);
    expect(await other.list()).toEqual([]);
    await expect(owner.submit({ ...input, summary: 'Changed' })).rejects.toThrow('conflict');
    expect(() => owner.submit({ ...input, requestKey: crypto.randomUUID(), tenantId: crypto.randomUUID() })).toThrow();
    await Promise.all([owner.submit({ ...input, requestKey: crypto.randomUUID() }), owner.submit({ ...input, requestKey: crypto.randomUUID() })]);
    await expect(owner.submit({ ...input, requestKey: crypto.randomUUID() })).rejects.toThrow('limit');
    await expect(reviewStudioBrief(database, 'ops', results[0].id, 'close')).rejects.toThrow('transition');
    await reviewStudioBrief(database, 'ops', results[0].id, 'review');
    await reviewStudioBrief(database, 'ops', results[0].id, 'close');
    const list = await owner.list();
    expect(list.find(({ id }) => id === results[0].id)).toMatchObject({ status: 'closed' });
    expect(JSON.stringify(list)).not.toContain('reviewedBy');
    expect(JSON.stringify(list)).not.toContain('ops');
    await client.exec("DELETE FROM saas_template.users WHERE id = 'owner'");
    expect(await owner.list()).toEqual([]);
  } finally { await fixture.client.close(); }
});
