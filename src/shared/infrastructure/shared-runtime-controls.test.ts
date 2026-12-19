/** @jest-environment node */
import { sharedRuntimeControlEvents, sharedRuntimeControls, tenants } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { claimScopedDispatch, createSharedRuntimeControls } from './shared-runtime-controls';

it('enforces only explicit scoped overrides, atomically audits versions and isolates concurrent requests', async () => {
  const fixture = await enterprisePostgres([tenants, sharedRuntimeControls, sharedRuntimeControlEvents]);
  const old = process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED;
  try {
    const { database } = fixture;
    const [first, second] = await database.insert(tenants).values([
      { slug: 'first-fixture', name: 'First' }, { slug: 'second-fixture', name: 'Second' },
    ]).returning();
    const scope = { tenantId: first.id, product: 'ai-workspace' as const };
    const service = createSharedRuntimeControls(database);
    const policy = { paused: false, requestsPerMinute: 2, alertUsdMicros: '1' };
    const save = (expectedVersion: number, value = policy) => service.save({ ...scope, expectedVersion,
      reason: 'Reviewed fixture policy', policy: value }, 'ops-fixture');
    const minute = new Date('2026-12-19T10:00:00Z');
    const claim = (target = scope, time = minute) => database.transaction((tx) => claimScopedDispatch(tx, target, time));
    process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED = 'true';
    await claim(); // no policy, old/future tenants unaffected
    await save(0);
    await expect(save(0)).rejects.toThrow('changed');
    const attempts = await Promise.allSettled([claim(), claim(), claim()]);
    expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(claim({ ...scope, tenantId: second.id })).resolves.toBeUndefined();
    await expect(database.transaction((tx) => claimScopedDispatch(tx, { ...scope, product: 'studio' }, minute))).resolves.toBeUndefined();
    const nextMinute = new Date(minute.getTime() + 60_000);
    await expect(claim(scope, nextMinute)).resolves.toBeUndefined();
    await save(1, { ...policy, paused: true });
    await expect(claim(scope, nextMinute)).rejects.toThrow('temporarily unavailable');
    delete process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED;
    await expect(claim()).resolves.toBeUndefined();
    process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED = 'true';
    await save(2, { ...policy, paused: false });
    await expect(claim(scope, nextMinute)).resolves.toBeUndefined();
    await expect(claim(scope, nextMinute)).rejects.toThrow('rate reached');
    const events = await database.select().from(sharedRuntimeControlEvents);
    expect(events).toHaveLength(3);
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ version: 2, actor: 'ops-fixture',
      previous: policy, next: { ...policy, paused: true } })]));
    await expect(service.save({ ...scope, tenantId: crypto.randomUUID(), expectedVersion: 0,
      reason: 'Invalid fixture tenant', policy }, 'ops-fixture')).rejects.toThrow('Target tenant');
    expect((await database.select().from(sharedRuntimeControls))).toHaveLength(1);
  } finally {
    if (old === undefined) delete process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED;
    else process.env.MKETY_SHARED_SCOPED_CONTROLS_ENABLED = old;
    await fixture.client.close();
  }
});
