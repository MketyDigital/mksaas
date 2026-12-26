/** @jest-environment node */
import { NextRequest } from 'next/server';

import { POST } from './route';

const mockStatus = jest.fn();
jest.mock('@/features/ai-runtime/server/studio-cpu-render-api', () => ({
  createStudioCpuRenderApi: () => ({ status: mockStatus }),
}));
jest.mock('@/features/product-contracts/server/studio-identity', () => ({
  studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio',
}));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: (database: unknown) => unknown) => run({}) }));
const flags = ['MKETY_STUDIO_RENDER_STATUS_ENABLED', 'MKETY_STUDIO_AUTH_ENABLED', 'MKETY_STUDIO_PORTAL_ENABLED'] as const;
const original = flags.map(flag => process.env[flag]);
const origin = 'https://studio.mkety.com';
function request(body: unknown = {}, from = origin, cookie = '__Host-mkety_studio=fixture') {
  return new NextRequest(origin + '/api/studio/render/status', { method: 'POST',
    headers: { origin: from, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
}
beforeEach(() => { jest.clearAllMocks(); flags.forEach(flag => { process.env[flag] = 'true'; }); });
afterAll(() => flags.forEach((flag, i) => {
  if (original[i] === undefined) delete process.env[flag]; else process.env[flag] = original[i];
}));
test('fails closed on any missing flag, foreign origin or missing cookie', async () => {
  for (const flag of flags) {
    delete process.env[flag];
    expect((await POST(request())).status).toBe(404);
    process.env[flag] = 'true';
  }
  expect((await POST(request({}, 'https://other.example'))).status).toBe(404);
  expect((await POST(request({}, origin, ''))).status).toBe(404);
  expect(mockStatus).not.toHaveBeenCalled();
});
test('returns only the service projection, with private no-store headers', async () => {
  mockStatus.mockResolvedValueOnce({ jobId: 'fixture', state: 'pending' });
  const response = await POST(request({ jobId: 'fixture' }));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toEqual({ jobId: 'fixture', state: 'pending' });
});
test('bounds input and hides private service errors', async () => {
  expect((await POST(request({ data: 'a'.repeat(3000) }))).status).toBe(404);
  expect(mockStatus).not.toHaveBeenCalled();
  mockStatus.mockRejectedValueOnce(new Error('private ledger detail'));
  const response = await POST(request());
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('private ledger detail');
});
