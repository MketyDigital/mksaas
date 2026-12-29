/** @jest-environment node */
import type { CapabilityRoute } from './capability-contracts';
import { executeScopedCapability } from './capability-runtime';
import { createMediaCapability, createSearchCapability, createTranscriptionCapability } from './capability-transports';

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

it('uses the explicit standard speech meter only after successful audio output', async () => {
  const speechRoute = { ...route, capability: 'speech-synthesis' as const, provider: 'azure-speech' };
  const audio = new TextEncoder().encode('RIFF0000WAVEfixture');
  const store = jest.fn().mockResolvedValue('artifact-a');
  const fetcher = jest.fn(async () => new Response(audio, { headers: { 'content-type': 'audio/wav' } }));
  const adapter = createMediaCapability(speechRoute, { kind: 'speech-synthesis', region: 'westus2',
    apiKey: 'fixture', voices: ['en-US-TestNeural'], metering: 'standard-ascii-v1' }, store, fetcher);
  const work = { capability: 'speech-synthesis' as const, scope: request.scope, text: 'Hello world!',
    locale: 'en-US', voice: 'en-US-TestNeural', format: 'wav' as const };
  await expect(adapter.execute({ ...work, text: '<hello>' }, signal)).rejects.toThrow('profile');
  expect(fetcher).not.toHaveBeenCalled();
  await expect(adapter.execute(work, signal)).resolves.toMatchObject({ receipt: { usage: {
    status: 'reported', units: [{ meter: 'speech-characters', quantity: '12' }],
  } } });
  expect(fetcher).toHaveBeenCalledTimes(1);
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

it('preserves reported image usage through private storage without inventing missing cache evidence', async () => {
  const imageRoute = { ...route, capability: 'image' as const, provider: 'azure-openai' };
  const store = jest.fn().mockResolvedValue('image-a');
  const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const usage = { input_tokens: 4, output_tokens: 5, total_tokens: 9,
    input_tokens_details: { text_tokens: 4, image_tokens: 0, cached_tokens: 1,
      cached_tokens_details: { cached_text_tokens: 1, cached_image_tokens: 0 } } };
  const data = [{ b64_json: Buffer.from(bytes).toString('base64') }];
  const fetcher = jest.fn().mockResolvedValueOnce(Response.json({ data, usage })).mockResolvedValueOnce(Response.json({ data }));
  const adapter = createMediaCapability(imageRoute, { kind: 'image', endpoint: 'https://test-resource.openai.azure.com',
    apiKey: 'fixture', sizes: { '1:1': '1024x1024' } }, store, fetcher);
  const work = { capability: 'image' as const, scope: request.scope, prompt: 'A blue square', aspectRatio: '1:1' as const, referenceArtifactIds: [] };
  await expect(adapter.execute(work, signal)).resolves.toMatchObject({ output: { artifactIds: ['image-a'] },
    receipt: { usage: { status: 'reported', units: expect.arrayContaining([
      { meter: 'input-text-tokens', quantity: '3' }, { meter: 'cached-input-text-tokens', quantity: '1' },
      { meter: 'output-image-tokens', quantity: '5' },
    ]) } } });
  await expect(adapter.execute(work, signal)).resolves.toMatchObject({ receipt: { usage: { status: 'unknown' } } });
  expect(store).toHaveBeenCalledTimes(2);
});

describe('Azure Speech transcription', () => {
  const bytes = new TextEncoder().encode('RIFF0000WAVEfixture');
  const spec = {
    capability: 'transcription' as const,
    scope: request.scope,
    artifactId: 'recording-a',
    locale: 'en-US',
  };
  const audioRoute = { ...route, capability: 'transcription' as const, provider: 'azure-speech' };
  const config = { endpoint: 'https://speech-example.cognitiveservices.azure.com', apiKey: 'fixture' };

  async function revision() {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return {
      revision: { ...scope, artifactId: spec.artifactId, revisionId: 'rev-a' },
      storage: 'azure-blob' as const,
      contentType: 'audio/wav',
      byteLength: bytes.byteLength,
      sha256: Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join(''),
    };
  }

  it('verifies the private revision before multipart upload and returns normalized timestamps', async () => {
    const artifact = await revision();
    const source = { resolve: jest.fn().mockResolvedValue(artifact), read: jest.fn().mockResolvedValue(bytes.buffer) };
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>(async () =>
      Response.json(
        {
          durationMilliseconds: 1200,
          combinedPhrases: [{ text: 'Hello' }],
          phrases: [{ text: 'Hello', offsetMilliseconds: 100, durationMilliseconds: 300 }],
        },
        { headers: { 'x-ms-request-id': 'fixture-request' } },
      ),
    );
    const result = await createTranscriptionCapability(audioRoute, config, source, fetcher).execute(spec, signal);
    expect(source.resolve).toHaveBeenCalledWith(spec.scope, spec.artifactId, signal);
    expect(source.read).toHaveBeenCalledWith(artifact, bytes.byteLength, signal);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe(config.endpoint + '/speechtotext/transcriptions:transcribe?api-version=2025-10-15');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', signal });
    expect(new Headers(init?.headers).has('content-type')).toBe(false);
    const form = init?.body as FormData;
    expect(form.get('definition')).toBe('{"locales":["en-US"]}');
    const audio = form.get('audio') as File;
    expect(audio.name).toBe('audio.wav');
    expect(audio.type).toBe('audio/wav');
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(bytes);
    expect(result.output).toEqual({
      capability: 'transcription',
      text: 'Hello',
      segments: [{ text: 'Hello', startMs: 100, endMs: 400 }],
    });
    expect(result.receipt).toMatchObject({ providerRequestId: 'fixture-request', usage: { status: 'unknown' } });
  });

  it('blocks wrong scope, wrong artifact, oversized content and tampered bytes before dispatch', async () => {
    const artifact = await revision();
    const source = { resolve: jest.fn(), read: jest.fn().mockResolvedValue(new Uint8Array(bytes.byteLength).buffer) };
    const fetcher = jest.fn();
    const adapter = createTranscriptionCapability(audioRoute, config, source, fetcher);
    for (const invalid of [
      { ...artifact, revision: { ...artifact.revision, tenantId: 'tenant-b' } },
      { ...artifact, revision: { ...artifact.revision, artifactId: 'recording-b' } },
      { ...artifact, byteLength: 20_000_001 },
      { ...artifact, contentType: 'text/html' },
    ]) {
      source.resolve.mockResolvedValueOnce(invalid);
      await expect(adapter.execute(spec, signal)).rejects.toThrow();
    }
    expect(source.read).not.toHaveBeenCalled();
    source.resolve.mockResolvedValueOnce(artifact);
    await expect(adapter.execute(spec, signal)).rejects.toThrow('checksum');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

it('reconciles cancellation before dispatch without calling the provider', async () => {
  const stop = new AbortController();
  const execute = jest.fn();
  const reconcile = jest.fn().mockResolvedValue(undefined);
  await expect(
    executeScopedCapability({
      request,
      scope,
      routeId: route.id,
      billingMode: 'sponsored',
      signal: stop.signal,
      resolve: async () => ({ route, execute }),
      admit: async () => {
        stop.abort();
        return { complete: jest.fn(), reconcile };
      },
    }),
  ).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  expect(reconcile).toHaveBeenCalledWith({ dispatched: false, receipt: undefined });
});

it('settles a verified provider result even after caller cancellation', async () => {
  const stop = new AbortController();
  const complete = jest.fn().mockResolvedValue(undefined);
  const reconcile = jest.fn();
  const receipt = {
    routeId: route.id,
    provider: route.provider,
    deployment: route.deployment,
    version: route.version,
    usage: { status: 'unknown' as const },
  };
  await expect(
    executeScopedCapability({
      request,
      scope,
      routeId: route.id,
      billingMode: 'sponsored',
      signal: stop.signal,
      resolve: async () => ({
        route,
        async execute() {
          stop.abort();
          return { output: { capability: 'web-search', results: [] }, receipt };
        },
      }),
      admit: async () => ({ complete, reconcile }),
    }),
  ).rejects.toThrow();
  expect(complete).toHaveBeenCalledWith(expect.objectContaining({ receipt }));
  expect(reconcile).not.toHaveBeenCalled();
});
