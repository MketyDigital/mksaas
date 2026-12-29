/** @jest-environment node */
import { studioLanguageRoutes } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioLanguageRegistry } from './studio-language-registry';

jest.mock('./provider-connections', () => ({ resolveStudioFoundryConnection: jest.fn() }));

it('approves an immutable paused rate version, then selects only its exact active Studio route', async () => {
  const fixture = await enterprisePostgres([studioLanguageRoutes]);
  const prior = process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
  try {
    const connection = { id: crypto.randomUUID(), resource: 'fixture', deployment: 'model', apiKey: 'fixture' };
    const resolve = jest.fn().mockResolvedValue(connection);
    const registry = createStudioLanguageRegistry(fixture.database, resolve);
    const meter = { minorPerUnit: '0.0001', providerUsdMicrosPerUnit: '0.01' };
    const policy = { connectionId: connection.id, resource: connection.resource, deployment: connection.deployment,
      modelVersion: 'v1', rateVersion: 'r1', tariff: { input: meter, cachedInput: meter, output: meter } };
    const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
    const request = { capability: 'language' as const, scope: { ...scope, idempotencyKey: 'job' },
      messages: [{ role: 'user' as const, content: 'Hello' }], maxOutputTokens: 10, search: 'off' as const };
    await expect(registry.approve({ ...policy, resource: 'other' }, 'ops')).rejects.toThrow('approved provider');
    const { id } = await registry.approve(policy, 'ops');
    await expect(registry.approve(policy, 'ops')).rejects.toThrow('already exists');
    process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = 'true';
    await expect(registry.selectRoute('language', scope, request, 'r1')).resolves.toBeNull();
    await registry.setEnabled(id, true, 'ops');
    await expect(registry.selectRoute('language', scope, request, 'unknown')).resolves.toBeNull();
    await expect(registry.selectRoute('language', { ...scope, product: 'ai-workspace' }, request, 'r1')).resolves.toBeNull();
    await expect(registry.selectRoute('language', scope, { ...request, search: 'native' }, 'r1')).rejects.toThrow('not approved');
    const selected = await registry.selectRoute('language', scope, request, 'r1');
    expect(selected?.adapter.route).toMatchObject({ id, allowedProducts: ['studio'], deployment: 'model' });
    expect(selected?.price).toMatchObject({ routeId: id, rateVersion: 'r1', meters: expect.arrayContaining([
      expect.objectContaining({ meter: 'output-tokens', maxQuantity: '10' }),
    ]) });
    await selected?.beforeDispatch();
    await registry.setEnabled(id, false, 'ops');
    await expect(selected?.beforeDispatch()).rejects.toThrow('paused');
    delete process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
    await expect(registry.selectRoute('language', scope, request, 'r1')).resolves.toBeNull();
  } finally {
    if (prior === undefined) delete process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
    else process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = prior;
    await fixture.client.close();
  }
});
