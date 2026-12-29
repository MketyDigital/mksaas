/** @jest-environment node */
import { studioImageRoutes } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { createStudioImageRegistry } from './studio-image-registry';

jest.mock('./provider-connections', () => ({ resolveStudioFoundryConnection: jest.fn() }));

it('keeps image routes separately paused and uses exact approved size and five-meter tariff', async () => {
  const fixture = await enterprisePostgres([studioImageRoutes]);
  const prior = process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
  const priorImage = process.env.MKETY_STUDIO_IMAGE_ENABLED;
  try {
    const connection = { id: crypto.randomUUID(), resource: 'fixture', deployment: 'image-model', apiKey: 'fixture' };
    const resolveConnection = jest.fn().mockResolvedValue(connection);
    const media = jest.fn((route) => ({ route, execute: jest.fn() }));
    const registry = createStudioImageRegistry(fixture.database, { resolveConnection, media });
    const meter = { minorPerUnit: '0.001', providerUsdMicrosPerUnit: '0.01' };
    const policy = { connectionId: connection.id, resource: connection.resource, deployment: connection.deployment,
      modelVersion: 'v1', rateVersion: 'r1', tariff: { inputText: meter, cachedInputText: meter,
        inputImage: meter, cachedInputImage: meter, outputImage: meter },
      sizes: { '1:1': { dimensions: '1024x1024', maxOutputTokens: 5000 } } };
    const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
    const request = { capability: 'image' as const, scope: { ...scope, idempotencyKey: 'job' },
      prompt: 'Fixture', referenceArtifactIds: [], aspectRatio: '1:1' as const };
    await expect(registry.approve({ ...policy, sizes: { '1:1': { dimensions: '1024x512', maxOutputTokens: 5000 } } }, 'ops')).rejects.toThrow('aspect ratio');
    const { id } = await registry.approve(policy, 'ops');
    await expect(registry.approve(policy, 'ops')).rejects.toThrow('already exists');
    process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = 'true';
    process.env.MKETY_STUDIO_IMAGE_ENABLED = 'true';
    await expect(registry.selectRoute('image', scope, request, 'r1')).resolves.toBeNull();
    await registry.setEnabled(id, true, 'ops');
    await expect(createStudioImageRegistry(fixture.database, { resolveConnection }).selectRoute('image', scope, request, 'r1')).resolves.toBeNull();
    await expect(registry.selectRoute('image', scope, request, 'r2')).resolves.toBeNull();
    await expect(registry.selectRoute('image', { ...scope, product: 'ai-workspace' }, request, 'r1')).resolves.toBeNull();
    await expect(registry.selectRoute('image', scope, { ...request, aspectRatio: '3:2' }, 'r1')).rejects.toThrow('not approved');
    await expect(registry.selectRoute('image', scope, { ...request, referenceArtifactIds: ['reference'] }, 'r1')).rejects.toThrow('image-edit');
    expect(media).not.toHaveBeenCalled();
    const selected = await registry.selectRoute('image', scope, request, 'r1');
    expect(selected?.price).toMatchObject({ routeId: id, rateVersion: 'r1', meters: expect.arrayContaining([
      { meter: 'input-image-tokens', maxQuantity: '0', ...meter },
      { meter: 'cached-input-image-tokens', maxQuantity: '0', ...meter },
      { meter: 'output-image-tokens', maxQuantity: '5000', ...meter },
    ]) });
    expect(media).toHaveBeenCalledWith(expect.objectContaining({ id, allowedProducts: ['studio'] }), expect.objectContaining({ sizes: { '1:1': '1024x1024' } }));
    await selected?.beforeDispatch();
    await registry.setEnabled(id, false, 'ops');
    await expect(selected?.beforeDispatch()).rejects.toThrow('paused');
    delete process.env.MKETY_STUDIO_IMAGE_ENABLED;
    await expect(registry.selectRoute('image', scope, request, 'r1')).resolves.toBeNull();
  } finally {
    if (prior === undefined) delete process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
    else process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = prior;
    if (priorImage === undefined) delete process.env.MKETY_STUDIO_IMAGE_ENABLED;
    else process.env.MKETY_STUDIO_IMAGE_ENABLED = priorImage;
    await fixture.client.close();
  }
});
