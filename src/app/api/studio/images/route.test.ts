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

it('requires independent flags, rejects injected routes and returns only a settled artifact reference', async () => {
  const flags = ['MKETY_STUDIO_IMAGE_ENABLED', 'MKETY_STUDIO_CAPABILITIES_ENABLED', 'MKETY_STUDIO_AUTH_ENABLED'];
  const old = flags.map((key) => process.env[key]);
  const origin = 'https://studio.mkety.com';
  const body = { tenantId: crypto.randomUUID(), projectId: crypto.randomUUID(), engagementId: crypto.randomUUID(),
    contractId: crypto.randomUUID(), operationKey: 'operation-1', prompt: 'Create a blue square', aspectRatio: '1:1' };
  const request = (input: unknown = body, source = origin) => new NextRequest(origin + '/api/studio/images', {
    method: 'POST', headers: { cookie: '__Host-mkety_studio=fixture', origin: source }, body: JSON.stringify(input),
  });
  try {
    flags.forEach((key) => process.env[key] = 'true');
    delete process.env.MKETY_STUDIO_IMAGE_ENABLED;
    expect((await POST(request())).status).toBe(404);
    process.env.MKETY_STUDIO_IMAGE_ENABLED = 'true';
    expect((await POST(request(body, 'https://foreign.example'))).status).toBe(404);
    expect((await POST(request({ ...body, routeId: 'customer-route' }))).status).toBe(400);
    expect((await POST(request({ ...body, referenceArtifactIds: ['private'] }))).status).toBe(400);
    expect(mockStorage).not.toHaveBeenCalled();
    const prepare = jest.fn().mockResolvedValue(undefined);
    const beforeDispatch = jest.fn().mockResolvedValue(undefined);
    mockStorage.mockReturnValue({ media: jest.fn(), prepare });
    mockSelect.mockResolvedValue({ beforeDispatch });
    mockRuntime.mockReturnValue(mockRun);
    mockRun.mockRejectedValueOnce(new Error('private accounting evidence'));
    const denied = await POST(request());
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain('accounting');
    const artifactId = crypto.randomUUID();
    mockRun.mockImplementationOnce(async (input) => {
      const resolver = mockRuntime.mock.calls.at(-1)![0].selectRoute;
      const selected = await resolver('image', input.scope, input.request, 'r1');
      await selected.beforeDispatch();
      return { output: { capability: 'image', artifactIds: [artifactId] }, receipt: { providerRequestId: 'private', usage: { status: 'reported' } } };
    });
    const response = await POST(request());
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ artifactId, status: 'rights-review-required' });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(beforeDispatch.mock.invocationCallOrder[0]);
    expect(mockRun).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: body.contractId,
      request: expect.objectContaining({ capability: 'image', referenceArtifactIds: [], prompt: body.prompt }) }));
  } finally {
    flags.forEach((key, i) => { if (old[i] === undefined) delete process.env[key]; else process.env[key] = old[i]; });
  }
});
