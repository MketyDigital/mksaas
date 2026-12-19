/** @jest-environment node */
import { aiProviderConnections, studioSpeechRoutes } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';
import type { createStudioPrivateMedia } from './studio-private-media';
import { createStudioSpeechConnections } from './studio-speech-connections';
import { createStudioSpeechRegistry } from './studio-speech-registry';

it('requires approved resource, exact tariff and separate enablement for bounded speech', async () => {
  const fixture = await enterprisePostgres([studioSpeechRoutes, aiProviderConnections]);
  const flags = ['MKETY_STUDIO_CAPABILITIES_ENABLED', 'MKETY_STUDIO_SPEECH_ENABLED', 'MKETY_CONNECTION_SECRET_ENCRYPTION_KEY'];
  const previous = flags.map((key) => process.env[key]);
  try {
    flags.forEach((key, i) => { process.env[key] = ['true', 'true', 'fixture-encryption-key-at-least-32-characters'][i]; });
    const media = jest.fn((route) => ({ route, execute: jest.fn() }));
    const registry = createStudioSpeechRegistry(fixture.database, { media } as unknown as ReturnType<typeof createStudioPrivateMedia>);
    const connections = createStudioSpeechConnections(fixture.database);
    const connection = await connections.save({ resource: 'fixture', region: 'westus2', apiKey: 'fixture-key' }, 'ops');
    expect(JSON.stringify(await connections.list())).not.toContain('fixture-key');
    const [stored] = await fixture.database.select().from(aiProviderConnections);
    expect(stored.secretRef).toMatch(/^enc:v1:/);
    expect(stored.secretRef).not.toContain('fixture-key');
    const policy = { connectionId: connection.id, capability: 'speech-synthesis', profile: 'standard-ascii-v1', resource: 'fixture', region: 'westus2',
      modelVersion: 'v1', rateVersion: 'r1', minorPerUnit: '0.01', providerUsdMicrosPerUnit: '0.01',
      voice: 'en-US-TestNeural', locale: 'en-US', maxCharacters: 20 };
    const scope = { product: 'studio' as const, tenantId: 'tenant', projectId: 'project' };
    const request = { ...policy, capability: 'speech-synthesis' as const, scope: { ...scope, idempotencyKey: 'operation' },
      text: 'Hello world!', format: 'wav' as const };
    const { id } = await registry.approve(policy, 'ops');
    await expect(registry.approve(policy, 'ops')).rejects.toThrow('already exists');
    await expect(registry.selectRoute('speech-synthesis', scope, request, 'r1')).resolves.toBeNull();
    await registry.setEnabled(id, true, 'ops');
    await expect(registry.selectRoute('speech-synthesis', scope, request, 'wrong')).resolves.toBeNull();
    await expect(registry.selectRoute('speech-synthesis', scope, { ...request, text: '你好' }, 'r1')).rejects.toThrow('profile');
    await expect(registry.selectRoute('speech-synthesis', scope, { ...request, voice: 'other' }, 'r1')).rejects.toThrow('profile');
    const selected = await registry.selectRoute('speech-synthesis', scope, request, 'r1');
    expect(selected?.price).toMatchObject({ routeId: id, meters: [{ meter: 'speech-characters', maxQuantity: '12',
      minorPerUnit: '0.01', providerUsdMicrosPerUnit: '0.01' }] });
    expect(media).toHaveBeenCalledWith(expect.objectContaining({ id, allowedProducts: ['studio'] }),
      expect.objectContaining({ metering: 'standard-ascii-v1' }));
    await selected?.beforeDispatch();
    await connections.save({ resource: 'fixture', region: 'westus2', apiKey: 'new-fixture-key' }, 'ops', connection.id);
    await expect(selected?.beforeDispatch()).rejects.toThrow('changed');
    await registry.setEnabled(id, false, 'ops');
    await expect(selected?.beforeDispatch()).rejects.toThrow('paused');
    await connections.disable(connection.id, 'ops');
    await expect(registry.setEnabled(id, true, 'ops')).rejects.toThrow('connection unavailable');
    delete process.env.MKETY_STUDIO_SPEECH_ENABLED;
    await expect(registry.selectRoute('speech-synthesis', scope, request, 'r1')).resolves.toBeNull();
  } finally {
    flags.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    await fixture.client.close();
  }
});
