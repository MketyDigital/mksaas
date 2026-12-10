jest.mock('@/features/ai-runtime/providers/central-runtime', () => ({
  runCentralAi: jest.fn(),
}));

jest.mock('@/features/projects/server/access', () => ({
  requireProjectAccess: jest.fn(),
}));

jest.mock('@/shared/db/request', () => ({
  withRequestDatabase: (work: () => Promise<Response>) => work(),
}));

jest.mock('@/shared/lib/env', () => ({
  env: { ENABLE_AI_FEATURES: true },
}));

jest.mock('@/shared/lib/logger', () => ({
  logger: { error: jest.fn() },
}));

import { runCentralAi } from '@/features/ai-runtime/providers/central-runtime';
import { requireProjectAccess } from '@/features/projects/server/access';

import { POST } from './route';

const mockedRunCentralAi = runCentralAi as jest.MockedFunction<typeof runCentralAi>;
const mockedRequireProjectAccess = requireProjectAccess as jest.MockedFunction<typeof requireProjectAccess>;

const access = {
  status: 'ok',
  session: { user: { id: 'user-1' } },
  tenant: { id: 'tenant-1', name: 'Mkety', slug: 'mkety' },
  project: { id: 'project-1', name: 'Support Portal', slug: 'support-portal' },
} as never;

describe('project AI Studio route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedRequireProjectAccess.mockResolvedValue(access);
  });

  it('sends a project-scoped helper request through managed AI without tools', async () => {
    mockedRunCentralAi.mockResolvedValue({
      text: 'Here is a helpful outline.',
      provider: 'workers-ai',
      nativeModel: 'model',
      source: 'managed',
    } as never);
    const request = new Request('https://mkety.test/api/ai-studio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'prototype', messages: [{ role: 'user', content: 'Sketch a support portal.' }] }),
    });

    const response = await POST(request, { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ answer: 'Here is a helpful outline.' });
    expect(mockedRequireProjectAccess).toHaveBeenCalledWith({ tenantSlug: 'mkety', projectSlug: 'support-portal' });
    expect(mockedRunCentralAi).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        projectId: 'project-1',
        actorUserId: 'user-1',
        taskClass: 'smart',
        maxOutputTokens: 1_600,
        system: expect.stringContaining('do not write to project files'),
      }),
    );
    expect(mockedRunCentralAi.mock.calls[0]?.[0]).not.toHaveProperty('tools');
  });

  it('does not invoke AI for a project the user cannot access', async () => {
    mockedRequireProjectAccess.mockResolvedValue({ status: 'forbidden', reason: 'Forbidden.' } as never);
    const request = new Request('https://mkety.test/api/ai-studio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'chat', messages: [{ role: 'user', content: 'Hello' }] }),
    });

    const response = await POST(request, { params: Promise.resolve({ tenant: 'mkety', project: 'other' }) });

    expect(response.status).toBe(403);
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });

  it('rejects malformed and tool-bearing message payloads', async () => {
    for (const messages of [
      [{ role: 'tool', content: 'run deployment' }],
      [{ role: 'user', content: ' '.repeat(4_001) }],
    ]) {
      const request = new Request('https://mkety.test/api/ai-studio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'chat', messages }),
      });
      const response = await POST(request, { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) });
      expect(response.status).toBe(400);
    }
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });
});
