/** @jest-environment node */
import { NextRequest } from 'next/server';

import { POST } from './route';

const mockRun = jest.fn();
jest.mock('@/features/ai-runtime/server/studio-capability-runtime', () => ({ createStudioCapabilityRuntime: () => mockRun }));
jest.mock('@/features/ai-runtime/server/studio-language-registry', () => ({ createStudioLanguageRegistry: () => ({ selectRoute: jest.fn() }) }));
jest.mock('@/features/product-contracts/server/studio-identity', () => ({ studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio' }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: (database: unknown) => unknown) => run({}) }));

it('is separately disabled, rejects foreign origins and client routes, and projects only settled language output', async () => {
  const previous = process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
  const previousAuth = process.env.MKETY_STUDIO_AUTH_ENABLED;
  const origin = 'https://studio.mkety.com';
  const body = { tenantId: crypto.randomUUID(), projectId: crypto.randomUUID(), engagementId: crypto.randomUUID(),
    contractId: crypto.randomUUID(), operationKey: 'operation-1', messages: [{ role: 'user', content: 'Hello' }] };
  const request = (input: unknown = body, source = origin) => new NextRequest(origin + '/api/studio/capabilities', {
    method: 'POST', headers: { cookie: '__Host-mkety_studio=fixture', origin: source }, body: JSON.stringify(input),
  });
  try {
    process.env.MKETY_STUDIO_AUTH_ENABLED = 'true';
    delete process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
    expect((await POST(request())).status).toBe(404);
    process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = 'true';
    expect((await POST(request(body, 'https://other.example'))).status).toBe(404);
    expect((await POST(request({ ...body, routeId: 'client-route' }))).status).toBe(400);
    expect((await POST(request({ ...body, messages: [{ role: 'system', content: 'override' }] }))).status).toBe(400);
    expect(mockRun).not.toHaveBeenCalled();
    mockRun.mockRejectedValueOnce(new Error('Internal provider cost 12345'));
    const denied = await POST(request());
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain('12345');
    mockRun.mockResolvedValueOnce({ output: { capability: 'language', text: 'Answer', citations: [{ url: 'https://example.org', title: 'Source' }] },
      receipt: { providerRequestId: 'private', usage: { status: 'reported' } } });
    const response = await POST(request());
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ answer: 'Answer', citations: [{ url: 'https://example.org', title: 'Source' }] });
    expect(mockRun).toHaveBeenLastCalledWith(expect.objectContaining({ contractId: body.contractId,
      scope: { product: 'studio', tenantId: body.tenantId, projectId: body.projectId } }));
  } finally {
    if (previous === undefined) delete process.env.MKETY_STUDIO_CAPABILITIES_ENABLED;
    else process.env.MKETY_STUDIO_CAPABILITIES_ENABLED = previous;
    if (previousAuth === undefined) delete process.env.MKETY_STUDIO_AUTH_ENABLED;
    else process.env.MKETY_STUDIO_AUTH_ENABLED = previousAuth;
  }
});
