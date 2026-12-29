/** @jest-environment node */
import { projects } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import type { CentralAiStreamEvent } from '../providers/sdk-stream';
import { streamWorkspaceReadOnlyConversation, streamWorkspaceReadOnlyStep, type WorkspaceReadOnlyEvent } from './workspace-read-only-tools';

jest.mock('./provider-connections', () => ({ resolveByokProviderConnection: jest.fn() }));

it('executes a typed project read only after measured settlement and renewed authorization', async () => {
  const fixture = await enterprisePostgres([projects]);
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID();
    const [project] = await database.insert(projects).values({ tenantId, name: 'Current project', slug: 'current' }).returning();
    const scope = { tenantId, projectId: project.id, runId: 'run', step: 1 };
    const settle = jest.fn().mockResolvedValue(undefined);
    const reconcile = jest.fn().mockResolvedValue(undefined);
    const admit = jest.fn().mockResolvedValue({ settle, reconcile });
    const authorize = jest.fn().mockResolvedValue(undefined);
    const request = { model: 'fixture', system: 'Fixture', messages: [{ role: 'user' as const, content: 'Describe project' }],
      signal: new AbortController().signal };
    const call: CentralAiStreamEvent = { type: 'tool-call', id: 'call', name: 'get_project_summary', input: {} };
    const finished: CentralAiStreamEvent = { type: 'finished', inputTokens: 2, outputTokens: 1, reason: 'tool-calls' };
    const collect = async (events: AsyncIterable<WorkspaceReadOnlyEvent>) => {
      const result: WorkspaceReadOnlyEvent[] = [];
      for await (const event of events) result.push(event);
      return result;
    };
    const dispatch = async function* () { yield call; yield finished; };
    const config = { database, scope, request, authorize, admit, dispatch };
    await expect(collect(streamWorkspaceReadOnlyStep(config))).resolves.toEqual([
      { type: 'tool-result', id: 'call', name: 'get_project_summary', result: { name: 'Current project', slug: 'current', type: 'app' } },
      finished,
    ]);
    expect(admit).toHaveBeenCalledWith(scope, expect.objectContaining({
      nativeSearch: false, tools: [expect.objectContaining({ name: 'get_project_summary' })],
    }));
    expect(settle.mock.invocationCallOrder[0]).toBeLessThan(authorize.mock.invocationCallOrder[1]);
    authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Revoked'));
    await expect(collect(streamWorkspaceReadOnlyStep(config))).rejects.toThrow('Revoked');
    await expect(collect(streamWorkspaceReadOnlyStep({ ...config,
      dispatch: async function* () { yield call; yield call; yield finished; },
    }))).rejects.toThrow('proposal');
    await expect(collect(streamWorkspaceReadOnlyStep({ ...config,
      dispatch: async function* () { yield { ...call, input: { tenantId: 'other' } }; yield finished; },
    }))).rejects.toThrow('proposal');
    await expect(collect(streamWorkspaceReadOnlyStep({ ...config, scope: { ...scope, tenantId: crypto.randomUUID() } })))
      .rejects.toThrow('project unavailable');
    await expect(collect(streamWorkspaceReadOnlyStep({ ...config,
      dispatch: async function* () { yield call; yield { ...finished, inputTokens: undefined }; },
    }))).rejects.toThrow('reconciliation');
    expect(reconcile).toHaveBeenCalledWith('usage_unknown');
  } finally {
    await fixture.client.close();
  }
});

it('continues once with locally verified tool results and a separate measured admission', async () => {
  const fixture = await enterprisePostgres([projects]);
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID();
    const [project] = await database.insert(projects).values({ tenantId, name: 'Current project', slug: 'current' }).returning();
    const scope = { tenantId, projectId: project.id, runId: 'run', step: 1 };
    const firstSettle = jest.fn().mockResolvedValue(undefined);
    const secondSettle = jest.fn().mockResolvedValue(undefined);
    const reconcile = jest.fn().mockResolvedValue(undefined);
    const admit = jest.fn().mockResolvedValueOnce({ settle: firstSettle, reconcile })
      .mockResolvedValueOnce({ settle: secondSettle, reconcile });
    const authorize = jest.fn().mockResolvedValue(undefined);
    const request = { model: 'fixture', system: 'Fixture', messages: [{ role: 'user' as const, content: 'Describe project' }],
      signal: new AbortController().signal };
    const dispatch = jest.fn<AsyncIterable<CentralAiStreamEvent>, [import('../providers/sdk-stream').CentralAiStreamRequest]>()
      .mockImplementationOnce(async function* () {
        yield { type: 'tool-call', id: 'call', name: 'get_project_summary', input: {} };
        yield { type: 'finished', inputTokens: 2, outputTokens: 1, reason: 'tool-calls' };
      }).mockImplementationOnce(async function* () {
        yield { type: 'text', text: 'Current project is an app.' };
        yield { type: 'finished', inputTokens: 3, outputTokens: 2, reason: 'stop' };
      });
    const config = { database, scope, request, authorize, admit, dispatch };
    const collected: WorkspaceReadOnlyEvent[] = [];
    for await (const event of streamWorkspaceReadOnlyConversation(config)) collected.push(event);
    expect(collected).toEqual([
      { type: 'tool-result', id: 'call', name: 'get_project_summary', result: { name: 'Current project', slug: 'current', type: 'app' } },
      { type: 'text', text: 'Current project is an app.' },
      { type: 'finished', inputTokens: 3, outputTokens: 2, reason: 'stop' },
    ]);
    expect(admit).toHaveBeenNthCalledWith(1, scope, expect.objectContaining({ tools: expect.any(Array) }));
    expect(admit).toHaveBeenNthCalledWith(2, { ...scope, step: 2 }, expect.objectContaining({
      tools: [], nativeSearch: false,
    }));
    expect(firstSettle.mock.invocationCallOrder[0]).toBeLessThan(admit.mock.invocationCallOrder[1]);
    expect(secondSettle).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[1][0].messages.slice(-2)).toEqual([
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'call', toolName: 'get_project_summary', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call', toolName: 'get_project_summary',
        output: { type: 'json', value: { name: 'Current project', slug: 'current', type: 'app' } } }] },
    ]);
    const denied = jest.fn().mockResolvedValueOnce({ settle: firstSettle, reconcile }).mockRejectedValueOnce(new Error('Insufficient funding'));
    dispatch.mockImplementationOnce(async function* () {
      yield { type: 'tool-call', id: 'call', name: 'get_project_summary', input: {} };
      yield { type: 'finished', inputTokens: 2, outputTokens: 1, reason: 'tool-calls' };
    });
    const collect = async (events: AsyncIterable<WorkspaceReadOnlyEvent>) => { for await (const event of events) { void event; } };
    await expect(collect(streamWorkspaceReadOnlyConversation({ ...config, admit: denied }))).rejects.toThrow('Insufficient funding');
    expect(dispatch).toHaveBeenCalledTimes(3);
    await expect(collect(streamWorkspaceReadOnlyConversation({ ...config, scope: { ...scope, step: 2 } })))
      .rejects.toThrow('must start');
    expect(dispatch).toHaveBeenCalledTimes(3);
  } finally {
    await fixture.client.close();
  }
});
