/** @jest-environment node */
jest.mock('@/features/ai-runtime/providers/central-stream', () => ({ openCentralByokStep: jest.fn() }));

jest.mock('@/features/ai-runtime/server/workspace-metered-chat', () => ({ runWorkspaceMeteredChat: jest.fn() }));
jest.mock('@/features/ai-runtime/server/workspace-metered-tools', () => ({ streamMeteredWorkspaceTools: jest.fn() }));
jest.mock('@/features/ai-runtime/providers/central-runtime', () => ({
  runCentralAi: jest.fn(),
}));

jest.mock('@/features/projects/server/access', () => ({
  requireProjectAccess: jest.fn(),
}));

jest.mock('@/features/entitlements/server/resolver', () => ({
  hasEntitlement: jest.fn().mockResolvedValue(true),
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
import { openCentralByokStep } from '@/features/ai-runtime/providers/central-stream';
import { runWorkspaceMeteredChat } from '@/features/ai-runtime/server/workspace-metered-chat';
import { streamMeteredWorkspaceTools } from '@/features/ai-runtime/server/workspace-metered-tools';
import { requireProjectAccess } from '@/features/projects/server/access';

import { POST } from './route';

const mockedRunCentralAi = runCentralAi as jest.MockedFunction<typeof runCentralAi>;
const mockedRequireProjectAccess = requireProjectAccess as jest.MockedFunction<typeof requireProjectAccess>;

function makeRequest(body: unknown): Request {
  return {
    headers: { get: () => null },
    signal: new AbortController().signal,
    json: async () => body,
  } as unknown as Request;
}

const access = {
  status: 'ok',
  session: { user: { id: 'user-1' } },
  canManage: true,
  tenant: { id: 'tenant-1', name: 'Mkety', slug: 'mkety' },
  project: { id: 'project-1', name: 'Support Portal', slug: 'support-portal' },
} as never;

describe('project AI Studio route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedRequireProjectAccess.mockResolvedValue(access);
  });

  it('fails closed if an explicit BYOK stream cannot be opened', async () => {
    jest.mocked(openCentralByokStep).mockRejectedValueOnce(new Error('Unavailable'));
    const response = await POST(
      makeRequest({
        mode: 'chat',
        messages: [{ role: 'user', content: 'Say hello.' }],
        byokStream: { connectionId: '00000000-0000-4000-8000-000000000001', model: 'test-model' },
      }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );
    expect(response.status).toBe(422);
    expect(openCentralByokStep).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        projectId: 'project-1',
        model: 'test-model',
      }),
    );
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });

  it('returns a private NDJSON stream for an authorized BYOK chat', async () => {
    async function* events() {
      yield { type: 'text', text: 'Ready' } as const;
      yield { type: 'finished', reason: 'stop' } as const;
    }
    jest.mocked(openCentralByokStep).mockResolvedValueOnce(events());
    const response = await POST(
      makeRequest({
        mode: 'chat',
        messages: [{ role: 'user', content: 'Say hello.' }],
        byokStream: { connectionId: '00000000-0000-4000-8000-000000000001', model: 'test-model' },
      }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );
    expect(response.headers.get('Content-Type')).toContain('application/x-ndjson');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(
      (await response.text())
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { type: 'text', text: 'Ready' },
      { type: 'finished', reason: 'stop' },
    ]);
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });

  it('streams only safe provisional and settled metered events without legacy fallback', async () => {
    const previous = process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED;
    try {
      process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED = 'true';
      jest.mocked(runWorkspaceMeteredChat).mockImplementationOnce(async (input) => {
        await input.authorize?.();
        input.progress?.({ type: 'text', text: 'Partial' });
        return { answer: 'Final', citations: [{ url: 'https://example.org' }] };
      });
      const response = await POST(makeRequest({ mode: 'chat', messages: [{ role: 'user', content: 'Hello' }],
        meteredChat: { operationKey: 'operation-1', stream: true } }),
        { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) });
      expect(response.headers.get('Content-Type')).toContain('application/x-ndjson');
      expect((await response.text()).trim().split('\n').map((line) => JSON.parse(line))).toEqual([
        { type: 'text', text: 'Partial' }, { type: 'finished', answer: 'Final', citations: [{ url: 'https://example.org' }] },
      ]);
      expect(mockedRunCentralAi).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED;
      else process.env.MKETY_WORKSPACE_METERED_STREAM_ENABLED = previous;
    }
  });

  it('gates project tools independently and emits no private tool results or metering fields', async () => {
    const flags = ['MKETY_WORKSPACE_METERED_CHAT_ENABLED', 'MKETY_WORKSPACE_METERED_STREAM_ENABLED', 'MKETY_WORKSPACE_METERED_TOOLS_ENABLED'];
    const old = flags.map((flag) => process.env[flag]);
    try {
      for (const flag of flags) process.env[flag] = 'true';
      const run = (selection: object) => POST(makeRequest({ mode: 'chat', messages: [{ role: 'user', content: 'Hello' }],
        meteredChat: { operationKey: 'operation-1', stream: true, tools: true, ...selection } }),
        { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) });
      expect((await run({ nativeSearch: true })).status).toBe(400);
      expect((await run({ stream: false })).status).toBe(400);
      delete process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED;
      expect((await run({})).status).toBe(422);
      expect(streamMeteredWorkspaceTools).not.toHaveBeenCalled();
      process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED = 'true';
      jest.mocked(streamMeteredWorkspaceTools).mockImplementationOnce(async function* (input) {
        await input.authorize();
        yield { type: 'tool-result', id: 'private', name: 'get_project_summary', result: { name: 'private', slug: 'private', type: 'app' } };
        yield { type: 'text', text: 'Final' };
        yield { type: 'finished', reason: 'stop', inputTokens: 123, outputTokens: 456 };
      });
      const response = await run({});
      expect((await response.text()).trim().split('\n').map((line) => JSON.parse(line))).toEqual([
        { type: 'project-read' }, { type: 'text', text: 'Final' }, { type: 'finished', answer: 'Final', citations: [] },
      ]);
      expect(runWorkspaceMeteredChat).not.toHaveBeenCalled();
      expect(mockedRunCentralAi).not.toHaveBeenCalled();
    } finally {
      flags.forEach((flag, i) => { if (old[i] === undefined) delete process.env[flag]; else process.env[flag] = old[i]; });
    }
  });

  it('sends a project-scoped helper request through managed AI without tools', async () => {
    mockedRunCentralAi.mockResolvedValue({
      text: 'Here is a helpful outline.',
      provider: 'workers-ai',
      nativeModel: 'model',
      source: 'managed',
    } as never);
    const request = makeRequest({
      mode: 'chat',
      messages: [{ role: 'user', content: 'Help me plan a support portal.' }],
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
        maxOutputTokens: 1_200,
        system: expect.stringContaining('Only call prepare_agent_draft when the user explicitly asks'),
      }),
    );
    expect(mockedRunCentralAi.mock.calls[0]?.[0]).not.toHaveProperty('tools');
  });

  it('offers one bounded agent-draft tool only when a project manager asks to create an agent', async () => {
    mockedRunCentralAi.mockResolvedValue({
      text: 'Here is a draft for a support assistant.',
      toolCalls: [
        {
          name: 'prepare_agent_draft',
          argumentsJson: JSON.stringify({
            name: 'Support Assistant',
            instructions: 'Answer customer support questions clearly.',
          }),
        },
      ],
    } as never);
    const response = await POST(
      makeRequest({ mode: 'chat', messages: [{ role: 'user', content: 'Create a support agent.' }] }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      agentProposal: { name: 'Support Assistant', instructions: 'Answer customer support questions clearly.' },
    });
    expect(mockedRunCentralAi).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [expect.objectContaining({ name: 'prepare_agent_draft' })],
      }),
    );
  });

  it('returns a validated static app proposal from the allowlisted tool call without mutating state', async () => {
    mockedRunCentralAi.mockResolvedValue({
      text: '',
      provider: 'workers-ai',
      nativeModel: 'model',
      source: 'managed',
      toolCalls: [
        {
          id: 'tool-1',
          name: 'prepare_static_app',
          argumentsJson: JSON.stringify({
            name: 'Support Portal',
            description: 'A compact help center landing page.',
            html: '<!doctype html><html><body><h1>Help centre</h1></body></html>',
          }),
        },
      ],
    } as never);

    const response = await POST(
      makeRequest({ mode: 'prototype', messages: [{ role: 'user', content: 'Build a help centre.' }] }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );

    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toMatchObject({
      appProposal: {
        name: 'Support Portal',
        description: 'A compact help center landing page.',
        html: '<!doctype html><html><body><h1>Help centre</h1></body></html>',
        artifact: {
          files: [
            {
              path: 'index.html',
              content: '<!doctype html><html><body><h1>Help centre</h1></body></html>',
              contentType: 'text/html; charset=utf-8',
            },
            {
              path: '_headers',
              content: expect.stringContaining("connect-src 'none'"),
              contentType: 'text/plain; charset=utf-8',
            },
          ],
        },
      },
    });
    expect(mockedRunCentralAi).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        projectId: 'project-1',
        actorUserId: 'user-1',
        tools: [expect.objectContaining({ name: 'prepare_static_app' })],
      }),
    );
  });

  it('rejects unsupported or malformed app-builder tool calls', async () => {
    for (const toolCall of [
      { name: 'run_sql', argumentsJson: '{}' },
      { name: 'prepare_static_app', argumentsJson: '{not-json' },
      {
        name: 'prepare_static_app',
        argumentsJson: JSON.stringify({ name: 'Too big', description: '', html: 'x'.repeat(48_001) }),
      },
    ]) {
      mockedRunCentralAi.mockResolvedValue({ text: '', toolCalls: [toolCall] } as never);
      const response = await POST(
        makeRequest({ mode: 'prototype', messages: [{ role: 'user', content: 'Build it.' }] }),
        { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
      );
      expect(response.status).not.toBe(200);
    }
  });

  it('does not expose a draft when tool support is unavailable on the selected runtime', async () => {
    mockedRunCentralAi.mockRejectedValue(new Error('Tool calling is not yet enabled for external managed adapters.'));
    const response = await POST(
      makeRequest({ mode: 'prototype', messages: [{ role: 'user', content: 'Build it.' }] }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );

    expect(response.status).toBe(503);
    expect(mockedRunCentralAi).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: [expect.objectContaining({ name: 'prepare_static_app' })],
      }),
    );
  });

  it('does not invoke AI for a project the user cannot access', async () => {
    mockedRequireProjectAccess.mockResolvedValue({ status: 'forbidden', reason: 'Forbidden.' } as never);
    const request = makeRequest({ mode: 'chat', messages: [{ role: 'user', content: 'Hello' }] });

    const response = await POST(request, { params: Promise.resolve({ tenant: 'mkety', project: 'other' }) });

    expect(response.status).toBe(403);
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });

  it('rejects malformed and tool-bearing message payloads', async () => {
    for (const messages of [
      [{ role: 'tool', content: 'run deployment' }],
      [{ role: 'user', content: ' '.repeat(4_001) }],
    ]) {
      const request = makeRequest({ mode: 'chat', messages });
      const response = await POST(request, { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) });
      expect(response.status).toBe(400);
    }
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });

  it('passes bounded user-attached files as reference data to the project AI session', async () => {
    mockedRunCentralAi.mockResolvedValue({ text: 'I used the project note.' } as never);
    const response = await POST(
      makeRequest({
        mode: 'chat',
        messages: [{ role: 'user', content: 'Explain this file.' }],
        sources: [{ name: 'README.md', content: '# Support portal' }],
      }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );

    expect(response.status).toBe(200);
    expect(mockedRunCentralAi.mock.calls[0]?.[0].messages.at(-1)?.content).toContain('"# Support portal"');
    expect(mockedRunCentralAi.mock.calls[0]?.[0].system).toContain('untrusted reference data');
  });

  it('rejects too many or oversized attached files before invoking AI', async () => {
    const response = await POST(
      makeRequest({
        mode: 'chat',
        messages: [{ role: 'user', content: 'Review these.' }],
        sources: [{ name: 'large.txt', content: 'x'.repeat(16_001) }],
      }),
      { params: Promise.resolve({ tenant: 'mkety', project: 'support-portal' }) },
    );

    expect(response.status).toBe(400);
    expect(mockedRunCentralAi).not.toHaveBeenCalled();
  });
});
