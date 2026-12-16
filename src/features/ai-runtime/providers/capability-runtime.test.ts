/** @jest-environment node */
import type { CapabilityRoute } from './capability-contracts';
import { executeScopedCapability } from './capability-runtime';
import { createMediaCapability, createSearchCapability } from './capability-transports';

const scope = { product: 'ai-workspace' as const, tenantId: 'tenant-a', projectId: 'project-a' };
const request = { capability: 'web-search', scope: { ...scope, idempotencyKey: 'step-1' }, query: 'Mkety', limit: 1 };
const route: CapabilityRoute = {
  id: 'route-a',
  provider: 'web-iq',
  deployment: 'search-a',
  version: '2026-12-16',
  capability: 'web-search',
  allowedProducts: ['ai-workspace'],
  billingClass: 'azure-direct',
  enabled: true,
};
const signal = new AbortController().signal;

it('dispatches only after scoped admission and preserves unknown search usage', async () => {
  const complete = jest.fn().mockResolvedValue(undefined);
  const admit = jest.fn().mockResolvedValue({ complete, reconcile: jest.fn() });
  const fetcher = jest.fn(async () => {
    expect(admit).toHaveBeenCalledTimes(1);
    return Response.json({
      traceId: 'trace-a',
      webResults: [
        { url: 'https://mkety.com', title: 'Mkety' },
        { url: 'https://example.test', title: 'Other' },
      ],
    });
  });
  const adapter = createSearchCapability(route, { provider: 'web-iq', apiKey: 'fixture' }, fetcher);
  const result = await executeScopedCapability({
    request,
    scope,
    routeId: route.id,
    billingMode: 'sponsored',
    signal,
    resolve: async () => adapter,
    admit,
  });
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.microsoft.ai/v3/search/web',
    expect.objectContaining({ redirect: 'error' }),
  );
  expect(result.output).toMatchObject({ results: [{ title: 'Mkety' }] });
  expect(result.receipt.usage).toEqual({ status: 'unknown' });
  expect(complete).toHaveBeenCalledWith(result);
});

it('refuses cross-project and BYOK fallback and reconciles a single failed dispatch', async () => {
  const fetcher = jest.fn(async () => new Response('', { status: 503 }));
  const adapter = createSearchCapability(route, { provider: 'web-iq', apiKey: 'fixture' }, fetcher);
  const reconcile = jest.fn().mockResolvedValue(undefined);
  const admit = jest.fn().mockResolvedValue({ complete: jest.fn(), reconcile });
  const input = {
    request,
    scope,
    routeId: route.id,
    billingMode: 'sponsored' as const,
    signal,
    resolve: async () => adapter,
    admit,
  };
  await expect(executeScopedCapability({ ...input, scope: { ...scope, projectId: 'project-b' } })).rejects.toThrow(
    'outside',
  );
  await expect(executeScopedCapability({ ...input, billingMode: 'byok' })).rejects.toThrow('billing mode');
  expect(admit).not.toHaveBeenCalled();
  await expect(executeScopedCapability(input)).rejects.toThrow('provider request failed');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(reconcile).toHaveBeenCalledTimes(1);
});

it('persists speech bytes through scoped storage and returns only an artifact identifier', async () => {
  const speechRoute = { ...route, capability: 'speech-synthesis' as const, provider: 'azure-speech' };
  const audio = new TextEncoder().encode('RIFF0000WAVEfixture');
  const store = jest.fn().mockResolvedValue('artifact-a');
  const fetcher = jest.fn(async () => new Response(audio, { headers: { 'content-type': 'audio/wav' } }));
  const adapter = createMediaCapability(
    speechRoute,
    {
      kind: 'speech-synthesis',
      region: 'westus2',
      apiKey: 'fixture',
      voices: ['en-US-TestNeural'],
    },
    store,
    fetcher,
  );
  const result = await adapter.execute(
    {
      capability: 'speech-synthesis',
      scope: request.scope,
      text: '<hello>',
      locale: 'en-US',
      voice: 'en-US-TestNeural',
      format: 'wav',
    },
    signal,
  );
  expect(fetcher).toHaveBeenCalledWith(
    expect.stringContaining('westus2.tts.speech.microsoft.com'),
    expect.objectContaining({
      body: expect.stringContaining('&lt;hello&gt;'),
    }),
  );
  expect(store).toHaveBeenCalledWith(request.scope, { bytes: audio, mimeType: 'audio/wav' }, signal);
  expect(result.output).toEqual({ capability: 'speech-synthesis', artifactIds: ['artifact-a'] });
});

it('rejects invalid image bytes before writing a private artifact', async () => {
  const imageRoute = { ...route, capability: 'image' as const, provider: 'azure-openai' };
  const store = jest.fn().mockResolvedValue('image-a');
  const fetcher = jest.fn(async () => Response.json({ data: [{ b64_json: 'YWJjZA==' }] }));
  const adapter = createMediaCapability(
    imageRoute,
    {
      kind: 'image',
      endpoint: 'https://test-resource.openai.azure.com',
      apiKey: 'fixture',
      sizes: { '1:1': '1024x1024' },
    },
    store,
    fetcher,
  );
  await expect(
    adapter.execute(
      {
        capability: 'image',
        scope: request.scope,
        prompt: 'A blue square',
        aspectRatio: '1:1',
        referenceArtifactIds: [],
      },
      signal,
    ),
  ).rejects.toThrow('PNG');
  expect(store).not.toHaveBeenCalled();
  expect(fetcher).toHaveBeenCalledWith(
    'https://test-resource.openai.azure.com/openai/v1/images/generations',
    expect.objectContaining({ redirect: 'error' }),
  );
});
