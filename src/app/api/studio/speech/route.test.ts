/** @jest-environment node */
import { NextRequest } from 'next/server';

import { POST } from './route';

const mockRun = jest.fn();
const mockStorage = jest.fn();
const mockSelect = jest.fn();
const mockRuntime = jest.fn();
jest.mock('@/features/ai-runtime/server/studio-capability-runtime', () => ({ createStudioCapabilityRuntime: (input: unknown) => mockRuntime(input) }));
jest.mock('@/features/ai-runtime/server/studio-approved-routes', () => ({ createStudioApprovedRoutes: () => mockSelect }));
jest.mock('@/features/ai-runtime/server/studio-private-media', () => ({ createStudioPrivateMedia: () => mockStorage() }));
jest.mock('@/features/product-contracts/server/studio-identity', () => ({ studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio' }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: (database: unknown) => unknown) => run({}) }));

const origin = 'https://studio.mkety.com';
const ids = {
  tenantId: '24e3d60b-6e2a-4fe4-a761-e4dde34907e3',
  projectId: '68afe9d2-1006-49fb-8b89-092a52c69c35',
  engagementId: 'f04b8c36-7e71-48e8-8c52-b0d2bca2cb93',
  contractId: '01b9b8f1-3769-4532-9d0f-15e67b96e936',
};
const synthesis = {
  ...ids,
  capability: 'speech-synthesis',
  operationKey: 'speech-op-0001',
  text: 'Hello from Studio.',
  voice: 'en-US-JennyNeural',
  format: 'mp3',
};
const transcription = {
  ...ids,
  capability: 'transcription',
  operationKey: 'speech-op-0002',
  artifactId: '9f6f0dd4-4d1c-4d7a-8ab9-4fd570a642c4',
};
const flagNames = [
  'MKETY_STUDIO_SPEECH_PORTAL_ENABLED',
  'MKETY_STUDIO_SPEECH_ENABLED',
  'MKETY_STUDIO_CAPABILITIES_ENABLED',
  'MKETY_STUDIO_AUTH_ENABLED',
] as const;
const previousFlags = flagNames.map((name) => process.env[name]);

function request(input: unknown = synthesis, source = origin, cookie = '__Host-mkety_studio=fixture') {
  return new NextRequest(origin + '/api/studio/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), origin: source },
    body: JSON.stringify(input),
  });
}
function enableFlags() {
  flagNames.forEach((name) => { process.env[name] = 'true'; });
}
function restoreFlags() {
  flagNames.forEach((name, index) => {
    if (previousFlags[index] === undefined) delete process.env[name];
    else process.env[name] = previousFlags[index];
  });
}
function makeStorage() {
  const prepare = jest.fn().mockResolvedValue(undefined);
  const media = jest.fn();
  mockStorage.mockReturnValue({ media, prepare });
  return { media, prepare };
}

beforeEach(() => {
  jest.clearAllMocks();
  enableFlags();
});

afterAll(restoreFlags);

it('fails closed unless every speech, capability and Studio auth flag is enabled', async () => {
  for (const name of flagNames) {
    delete process.env[name];
    expect((await POST(request())).status).toBe(404);
    process.env[name] = 'true';
  }
  expect(mockRuntime).not.toHaveBeenCalled();
  expect(mockStorage).not.toHaveBeenCalled();
});

it('rejects a foreign origin, missing Studio cookie and injected provider route before runtime dispatch', async () => {
  expect((await POST(request(synthesis, 'https://foreign.example'))).status).toBe(404);
  expect((await POST(request(synthesis, origin, ''))).status).toBe(404);
  expect((await POST(request({ ...synthesis, routeId: 'client-selected-route' }))).status).toBe(400);
  expect(mockRuntime).not.toHaveBeenCalled();
  expect(mockStorage).not.toHaveBeenCalled();
});

it('returns only a rights-review artifact reference after authorized synthesis dispatch', async () => {
  const { prepare } = makeStorage();
  const beforeDispatch = jest.fn().mockResolvedValue(undefined);
  mockSelect.mockResolvedValue({ beforeDispatch });
  mockRuntime.mockReturnValue(mockRun);
  const artifactId = 'd6a31888-31a8-466e-a216-3b3e89d8d2ca';
  mockRun.mockImplementationOnce(async (input) => {
    const resolver = mockRuntime.mock.calls.at(-1)![0].selectRoute;
    const selected = await resolver('speech-synthesis', input.scope, input.request, 'speech-rate-v1');
    await selected.beforeDispatch();
    return { output: { capability: 'speech-synthesis', artifactIds: [artifactId] },
      receipt: { providerRequestId: 'private-provider-id', usage: { status: 'reported' } } };
  });

  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ artifactId, status: 'rights-review-required' });
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(beforeDispatch).toHaveBeenCalledTimes(1);
  expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(beforeDispatch.mock.invocationCallOrder[0]);
  expect(mockRun).toHaveBeenCalledWith(expect.objectContaining({
    contractId: ids.contractId,
    engagementId: ids.engagementId,
    scope: { product: 'studio', tenantId: ids.tenantId, projectId: ids.projectId },
    request: { capability: 'speech-synthesis', scope: { product: 'studio', tenantId: ids.tenantId,
      projectId: ids.projectId, idempotencyKey: synthesis.operationKey }, text: synthesis.text,
      voice: synthesis.voice, locale: 'en-US', format: synthesis.format },
  }));
});

it('returns normalized transcription text and segments without exposing a download grant', async () => {
  makeStorage();
  mockSelect.mockResolvedValue({ beforeDispatch: jest.fn().mockResolvedValue(undefined) });
  mockRuntime.mockReturnValue(mockRun);
  const segments = [{ startMs: 0, endMs: 900, text: 'Hello there.' }];
  mockRun.mockImplementationOnce(async (input) => {
    const resolver = mockRuntime.mock.calls.at(-1)![0].selectRoute;
    const selected = await resolver('transcription', input.scope, input.request, 'speech-rate-v1');
    await selected.beforeDispatch();
    return { output: { capability: 'transcription', text: 'Hello there.', segments },
      receipt: { providerRequestId: 'private-provider-id', usage: { status: 'reported' } } };
  });

  const response = await POST(request(transcription));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ text: 'Hello there.', segments });
  expect(mockRun).toHaveBeenCalledWith(expect.objectContaining({
    request: { capability: 'transcription', scope: { product: 'studio', tenantId: ids.tenantId,
      projectId: ids.projectId, idempotencyKey: transcription.operationKey },
      artifactId: transcription.artifactId, locale: 'en-US' },
  }));
});

it('hides internal provider and accounting failures behind the generic unavailable response', async () => {
  makeStorage();
  mockRuntime.mockReturnValue(mockRun);
  mockRun.mockRejectedValueOnce(new Error('private provider cost and request token'));
  const response = await POST(request());
  expect(response.status).toBe(404);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.text();
  expect(body).not.toContain('provider');
  expect(body).not.toContain('cost');
  expect(body).not.toContain('request token');
});
