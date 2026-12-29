/** @jest-environment node */

jest.mock('@/features/entitlements/server/resolver', () => ({ hasEntitlement: jest.fn() }));
jest.mock('@/features/projects/server/access', () => ({ requireProjectAccess: jest.fn() }));
jest.mock('@/features/projects/server/workspace-builder-store', () => ({ createWorkspaceBuilderStore: jest.fn() }));
jest.mock('@/features/projects/server/workspace-original-storage', () => ({ createWorkspaceOriginalStorage: jest.fn() }));
jest.mock('@/features/projects/workspaces/ai/builder-export', () => ({ exportBuilderZip: jest.fn() }));
jest.mock('@/features/projects/workspaces/ai/workspace-sandbox-task-plan-store', () => ({
  enqueueWorkspaceSandboxTask: jest.fn(),
  cancelWorkspaceSandboxTask: jest.fn(),
  readWorkspaceSandboxTaskResult: jest.fn(),
}));
jest.mock('@/features/projects/workspaces/ai/workspace-sandbox-preview-store', () => ({ createWorkspaceSandboxPreviewStore: jest.fn() }));
jest.mock('@/features/projects/workspaces/ai/workspace-sandbox-preview-config', () => ({ workspaceSandboxPreviewConfig: jest.fn() }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (work: (database: unknown) => Promise<Response>) => work({}) }));
jest.mock('@/shared/lib/env', () => ({ env: { ENABLE_AI_FEATURES: true } }));

import { createHash } from 'node:crypto';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { createWorkspaceBuilderStore } from '@/features/projects/server/workspace-builder-store';
import { createWorkspaceOriginalStorage } from '@/features/projects/server/workspace-original-storage';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import { cancelWorkspaceSandboxTask, enqueueWorkspaceSandboxTask, readWorkspaceSandboxTaskResult } from '@/features/projects/workspaces/ai/workspace-sandbox-task-plan-store';
import { createWorkspaceSandboxPreviewStore } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-store';
import { workspaceSandboxPreviewConfig } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-config';
import { env } from '@/shared/lib/env';

import { DELETE, GET, PATCH, POST } from './route';

const access = {
  status: 'ok',
  session: { user: { id: 'user-1' } },
  tenant: { id: '11111111-1111-4111-8111-111111111111' },
  project: { id: '22222222-2222-4222-8222-222222222222' },
} as never;
const revision = {
  id: '33333333-3333-4333-8333-333333333333',
  sha256: 'a'.repeat(64),
  manifest: { version: 1, files: [{ path: 'index.html', content: '<h1>Fixture</h1>' }], sha256: 'a'.repeat(64) },
};
const zip = new Uint8Array([80, 75, 3, 4]);
const source = {
  revision: {
    product: 'ai-workspace' as const,
    tenantId: '11111111-1111-4111-8111-111111111111',
    projectId: '22222222-2222-4222-8222-222222222222',
    artifactId: '44444444-4444-4444-8444-444444444444',
    revisionId: '55555555-5555-4555-8555-555555555555',
  },
  storage: 'azure-blob' as const,
  sha256: createHash('sha256').update(zip).digest('hex'),
  byteLength: zip.byteLength,
  contentType: 'application/zip',
};
const builderStore = { read: jest.fn() };
const storage = {
  prepare: jest.fn(),
  content: { store: jest.fn(), resolve: jest.fn() },
};
function context() {
  return { params: Promise.resolve({ tenant: 'tenant-a', project: 'project-a' }) };
}
function request(method: 'GET' | 'POST' | 'DELETE' | 'PATCH', url = 'https://example.test/api/sandbox', body?: string, extraHeaders: Record<string, string> = {}) {
  return new Request(url, { method, ...(body === undefined ? {} : { body }), headers: extraHeaders });
}
function enable() {
  process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED = 'true';
  process.env.MKETY_WORKSPACE_BUILDER_ENABLED = 'true';
  process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED = 'true';
  process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED = 'true';
}
function disable() {
  delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED;
  delete process.env.MKETY_WORKSPACE_BUILDER_ENABLED;
  delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED;
  delete process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED;
}

describe('workspace sandbox task API', () => {
  const previous = {
    api: process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED,
    worker: process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED,
    originals: process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED,
    builder: process.env.MKETY_WORKSPACE_BUILDER_ENABLED,
  };
  const mutableEnv = env as { ENABLE_AI_FEATURES: boolean };

  beforeEach(() => {
    jest.clearAllMocks();
    mutableEnv.ENABLE_AI_FEATURES = true;
    enable();
    jest.mocked(workspaceSandboxPreviewConfig).mockReturnValue(null);
    jest.mocked(requireProjectAccess).mockResolvedValue(access);
    jest.mocked(hasEntitlement).mockResolvedValue(true);
    builderStore.read.mockResolvedValue(revision);
    storage.prepare.mockResolvedValue(undefined);
    storage.content.store.mockResolvedValue(source.revision.artifactId);
    storage.content.resolve.mockResolvedValue(source);
    jest.mocked(createWorkspaceBuilderStore).mockReturnValue(builderStore as never);
    jest.mocked(createWorkspaceOriginalStorage).mockReturnValue(storage as never);
    jest.mocked(exportBuilderZip).mockReturnValue(zip as never);
    jest.mocked(enqueueWorkspaceSandboxTask).mockResolvedValue({ jobId: '66666666-6666-4666-8666-666666666666', status: 'queued' } as never);
    jest.mocked(readWorkspaceSandboxTaskResult).mockResolvedValue({ state: 'pending' } as never);
  });

  afterAll(() => {
    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    restore('MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED', previous.api);
    restore('MKETY_WORKSPACE_SANDBOX_TASK_ENABLED', previous.worker);
    restore('MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED', previous.originals);
    restore('MKETY_WORKSPACE_BUILDER_ENABLED', previous.builder);
  });

  it('fails closed if the route gate or AI feature flag is off', async () => {
    disable();
    expect((await GET(request('GET'), context())).status).toBe(404);
    expect(requireProjectAccess).not.toHaveBeenCalled();
    enable();
    mutableEnv.ENABLE_AI_FEATURES = false;
    expect((await POST(request('POST', undefined, '{}', { 'content-type': 'application/json' }), context())).status).toBe(404);
    expect(requireProjectAccess).not.toHaveBeenCalled();
  });

  it('rejects cross-site writes before resolving project access', async () => {
    const response = await POST(request('POST', undefined, '{}', {
      'content-type': 'application/json', 'sec-fetch-site': 'cross-site',
    }), context());
    expect(response.status).toBe(403);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(requireProjectAccess).not.toHaveBeenCalled();
  });

  it('exports an authorized immutable revision into private storage and queues the pinned task', async () => {
    const response = await POST(request('POST', undefined, JSON.stringify({
      operationKey: '77777777-7777-4777-8777-777777777777', revisionId: revision.id, task: 'build',
    }), { 'content-type': 'application/json' }), context());
    expect(response.status).toBe(202);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({
      jobId: '66666666-6666-4666-8666-666666666666', status: 'queued',
    });
    expect(storage.content.store).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: expect.stringMatching(/^workspace-builder-source:[a-f0-9]{64}$/) }),
      { bytes: zip, mimeType: 'application/zip' },
      expect.any(AbortSignal),
    );
    expect(enqueueWorkspaceSandboxTask).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ task: 'build', source, scope: expect.objectContaining({ userId: 'user-1' }) }),
      expect.any(Function),
    );
  });

  it('rejects a stored source with matching size but different bytes', async () => {
    storage.content.resolve.mockResolvedValueOnce({ ...source, sha256: 'f'.repeat(64) });
    const response = await POST(request('POST', undefined, JSON.stringify({
      operationKey: '77777777-7777-4777-8777-777777777777', revisionId: revision.id, task: 'build',
    }), { 'content-type': 'application/json' }), context());
    expect(response.status).toBe(503);
    expect(enqueueWorkspaceSandboxTask).not.toHaveBeenCalled();
  });

  it('returns a private pending result for the authorized owner', async () => {
    const response = await GET(request('GET', 'https://example.test/api/sandbox?jobId=66666666-6666-4666-8666-666666666666'), context());
    expect(response.status).toBe(202);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({ state: 'pending' });
    expect(readWorkspaceSandboxTaskResult).toHaveBeenCalledWith({}, {
      jobId: '66666666-6666-4666-8666-666666666666',
      tenantId: '11111111-1111-4111-8111-111111111111',
      projectId: '22222222-2222-4222-8222-222222222222',
      userId: 'user-1',
    });
  });
  it('keeps ordinary pending tasks visible with preview enabled', async () => {
    jest.mocked(workspaceSandboxPreviewConfig).mockReturnValue({ previewDomain: 'preview.example.net', platformOrigin: 'https://example.test' });
    const findLease = jest.fn().mockResolvedValue(null);
    jest.mocked(createWorkspaceSandboxPreviewStore).mockReturnValue({ findLease } as never);
    const id = '66666666-6666-4666-8666-666666666666';
    const result = await GET(request('GET', 'https://example.test/api/sandbox?jobId=' + id), context());
    expect(result.status).toBe(202);
    await expect(result.json()).resolves.toEqual({ state: 'pending' });
    findLease.mockRejectedValueOnce(new Error('integrity failure'));
    expect((await GET(request('GET', 'https://example.test/api/sandbox?jobId=' + id), context())).status).toBe(503);
  });
  it('reports reconciliation distinctly without exposing provisional output', async () => {
    jest.mocked(readWorkspaceSandboxTaskResult).mockResolvedValue({ state: 'reconcile' });
    const response = await GET(request('GET', 'https://example.test/api/sandbox?jobId=66666666-6666-4666-8666-666666666666'), context());
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ state: 'reconcile' });
  });
  it('issues a scoped preview ticket only from the configured platform origin', async () => {
    jest.mocked(workspaceSandboxPreviewConfig).mockReturnValue({ previewDomain: 'preview.example.net', platformOrigin: 'https://example.test' });
    const issueTicket = jest.fn().mockResolvedValue({ code: 'a'.repeat(43), expiresAt: 123 });
    jest.mocked(createWorkspaceSandboxPreviewStore).mockReturnValue({ issueTicket } as never);
    const id = '66666666-6666-4666-8666-666666666666';
    const body = JSON.stringify({ jobId: id });
    const denied = await PATCH(request('PATCH', undefined, body, { 'content-type': 'application/json', origin: 'https://evil.test' }), context());
    expect(denied.status).toBe(403);
    expect(issueTicket).not.toHaveBeenCalled();
    const result = await PATCH(request('PATCH', undefined, body, { 'content-type': 'application/json', origin: 'https://example.test' }), context());
    expect(result.status).toBe(200);
    expect(issueTicket).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id, userId: 'user-1', product: 'ai-workspace' }));
    await expect(result.json()).resolves.toEqual({ code: 'a'.repeat(43), expiresAt: 123,
      action: 'https://' + id + '.preview.example.net/.mkety-preview/session' });
  });

  it('requests cancellation only for the authorized owner and reports an unconfirmed stop', async () => {
    jest.mocked(cancelWorkspaceSandboxTask).mockResolvedValue({ state: 'cancelling' });
    const response = await DELETE(request('DELETE', undefined,
      JSON.stringify({ jobId: '66666666-6666-4666-8666-666666666666' }),
      { 'content-type': 'application/json' }), context());
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ state: 'cancelling' });
    expect(cancelWorkspaceSandboxTask).toHaveBeenCalledWith({}, {
      jobId: '66666666-6666-4666-8666-666666666666',
      tenantId: '11111111-1111-4111-8111-111111111111',
      projectId: '22222222-2222-4222-8222-222222222222', userId: 'user-1',
    });
  });

  it('rejects cross-site cancellation before accessing the database', async () => {
    const response = await DELETE(request('DELETE', undefined, '{}',
      { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }), context());
    expect(response.status).toBe(403);
    expect(cancelWorkspaceSandboxTask).not.toHaveBeenCalled();
  });
});
