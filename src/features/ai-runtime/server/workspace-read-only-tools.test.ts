/** @jest-environment node */
import { projects } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import type { CentralAiStreamEvent } from '../providers/sdk-stream';
import { streamWorkspaceReadOnlyStep, type WorkspaceReadOnlyEvent } from './workspace-read-only-tools';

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
