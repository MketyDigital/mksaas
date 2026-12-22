/** @jest-environment node */

jest.mock('@/features/entitlements/server/resolver', () => ({ hasEntitlement: jest.fn() }));
jest.mock('@/features/projects/server/access', () => ({ requireProjectAccess: jest.fn() }));
jest.mock('@/features/projects/server/workspace-builder-store', () => ({ createWorkspaceBuilderStore: jest.fn() }));
jest.mock('@/features/projects/workspaces/ai/builder-export', () => ({ exportBuilderZip: jest.fn() }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (work: (database: unknown) => Promise<Response>) => work({}) }));
jest.mock('@/shared/lib/env', () => ({ env: { ENABLE_AI_FEATURES: true } }));

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { createWorkspaceBuilderStore } from '@/features/projects/server/workspace-builder-store';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import { env } from '@/shared/lib/env';

import { GET, POST } from './route';

const access = {
  status: 'ok',
  session: { user: { id: 'user-1' } },
  tenant: { id: 'tenant-1' },
  project: { id: 'project-1' },
} as never;
const revision = {
  id: '00000000-0000-4000-8000-000000000001',
  sha256: 'a'.repeat(64),
  manifest: [{ path: 'index.html', content: '<h1>Private source</h1>' }],
};
const store = {
  create: jest.fn(),
  patch: jest.fn(),
  head: jest.fn(),
  read: jest.fn(),
  list: jest.fn(),
};

function context() {
  return { params: Promise.resolve({ tenant: 'tenant-a', project: 'project-a' }) };
}
function request(method: 'GET' | 'POST', url: string | undefined = 'https://example.test/api/builder', body?: string, headers: Record<string, string> = {}) {
  return new Request(url ?? 'https://example.test/api/builder', { method, ...(body === undefined ? {} : { body }), headers });
}

describe('workspace builder route', () => {
  const previousFlag = process.env.MKETY_WORKSPACE_BUILDER_ENABLED;
  const mutableEnv = env as { ENABLE_AI_FEATURES: boolean };

  beforeEach(() => {
    jest.clearAllMocks();
    mutableEnv.ENABLE_AI_FEATURES = true;
    process.env.MKETY_WORKSPACE_BUILDER_ENABLED = 'true';
    jest.mocked(requireProjectAccess).mockResolvedValue(access);
    jest.mocked(hasEntitlement).mockResolvedValue(true);
    store.create.mockResolvedValue(revision);
    store.patch.mockResolvedValue(revision);
    store.head.mockResolvedValue(revision);
    store.read.mockResolvedValue(revision);
    store.list.mockResolvedValue([revision]);
    jest.mocked(createWorkspaceBuilderStore).mockReturnValue(store as never);
    jest.mocked(exportBuilderZip).mockReturnValue(new Uint8Array([80, 75, 3, 4]) as never);
  });

  afterAll(() => {
    if (previousFlag === undefined) delete process.env.MKETY_WORKSPACE_BUILDER_ENABLED;
    else process.env.MKETY_WORKSPACE_BUILDER_ENABLED = previousFlag;
  });

  it('fails closed when either feature flag is disabled', async () => {
    process.env.MKETY_WORKSPACE_BUILDER_ENABLED = 'false';
    const response = await GET(request('GET'), context());
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(requireProjectAccess).not.toHaveBeenCalled();

    process.env.MKETY_WORKSPACE_BUILDER_ENABLED = 'true';
    mutableEnv.ENABLE_AI_FEATURES = false;
    expect((await POST(request('POST', undefined, JSON.stringify({ action: 'create', files: [{ path: 'index.html', content: 'x' }] }), { 'content-type': 'application/json' }), context())).status).toBe(404);
    expect(requireProjectAccess).not.toHaveBeenCalled();
  });

  it('returns a private no-store revision listing scoped from authorized project access', async () => {
    const response = await GET(request('GET'), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({ revision, history: [revision] });
    expect(requireProjectAccess).toHaveBeenCalledWith({ tenantSlug: 'tenant-a', projectSlug: 'project-a' });
    expect(createWorkspaceBuilderStore).toHaveBeenCalledWith({}, { tenantId: 'tenant-1', projectId: 'project-1', userId: 'user-1' });
  });

  it('hides the route from denied project access and missing entitlement', async () => {
    jest.mocked(requireProjectAccess).mockResolvedValueOnce({ status: 'denied' } as never);
    expect((await GET(request('GET'), context())).status).toBe(404);
    expect(createWorkspaceBuilderStore).not.toHaveBeenCalled();

    jest.mocked(hasEntitlement).mockResolvedValueOnce(false);
    expect((await POST(request('POST', undefined, JSON.stringify({ action: 'create', files: [{ path: 'index.html', content: 'x' }] }), { 'content-type': 'application/json' }), context())).status).toBe(404);
    expect(createWorkspaceBuilderStore).not.toHaveBeenCalled();
  });

  it('rejects cross-site writes before opening project access', async () => {
    const response = await POST(request('POST', undefined, '{}', { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }), context());
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(requireProjectAccess).not.toHaveBeenCalled();
  });

  it('rejects malformed, non-JSON and schema-invalid writes without saving', async () => {
    expect((await POST(request('POST', undefined, '{', { 'content-type': 'application/json' }), context())).status).toBe(400);
    expect((await POST(request('POST', undefined, JSON.stringify({ action: 'create', files: [], extra: true }), { 'content-type': 'application/json' }), context())).status).toBe(400);
    expect((await POST(request('POST', undefined, '{}', { 'content-type': 'text/plain' }), context())).status).toBe(400);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('creates a revision and returns a private response', async () => {
    const response = await POST(request('POST', undefined, JSON.stringify({ action: 'create', files: [{ path: 'index.html', content: '<h1>Hello</h1>' }] }), { 'content-type': 'application/json' }), context());
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({ revision, history: [revision] });
    expect(store.create).toHaveBeenCalledWith([{ path: 'index.html', content: '<h1>Hello</h1>' }]);
  });

  it('rejects an invalid revision query and preserves ZIP privacy headers', async () => {
    expect((await GET(request('GET', 'https://example.test/api/builder?id=bad'), context())).status).toBe(400);
    const response = await GET(request('GET', `https://example.test/api/builder?id=${revision.id}&download=zip`), context());
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(exportBuilderZip).toHaveBeenCalledWith(revision.manifest, revision.sha256);
  });

  it('maps stale revision conflicts to 409', async () => {
    store.patch.mockRejectedValueOnce(new Error('stale revision'));
    const response = await POST(request('POST', undefined, JSON.stringify({
      action: 'patch',
      expectedId: revision.id,
      expectedDigest: revision.sha256,
      changes: [{ path: 'index.html', before: '<h1>Old</h1>', after: '<h1>New</h1>' }],
    }), { 'content-type': 'application/json' }), context());
    expect(response.status).toBe(409);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });
});
