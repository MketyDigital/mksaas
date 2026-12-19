/** @jest-environment node */
import { projects } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { resolveWorkspaceFoundryConnection } from './provider-connections';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import { readMeteredChatSettings } from './workspace-metered-chat';
import { mapWorkspaceSdkReceipt, streamMeteredWorkspaceTools } from './workspace-metered-tools';
import type { CapabilityRoute } from '../providers/capability-contracts';
import { streamCentralSdkStep } from '../providers/sdk-stream';

jest.mock('./provider-connections', () => ({ resolveWorkspaceFoundryConnection: jest.fn() }));
jest.mock('./workspace-capability-admission', () => ({ createWorkspaceCapabilityAdmission: jest.fn() }));
jest.mock('./workspace-metered-chat', () => ({ readMeteredChatSettings: jest.fn() }));
jest.mock('@ai-sdk/azure', () => ({ createAzure: () => ({ responses: () => ({}) }) }));
jest.mock('../providers/sdk-stream', () => ({ streamCentralSdkStep: jest.fn() }));

const route: CapabilityRoute = { id: 'connection', provider: 'azure-openai', deployment: 'model', version: 'v1',
  capability: 'language', allowedProducts: ['ai-workspace'], enabled: true, billingClass: 'azure-direct' };
const evidence = { providerMetadata: { azure: { responseId: 'response-fixture' } }, usage: {
  inputTokens: 10, outputTokens: 4, raw: { input_tokens: 10, output_tokens: 4, total_tokens: 14,
    input_tokens_details: { cached_tokens: 3 } },
} };
it('requires raw provider evidence rather than normalized or invented cache counts', () => {
  expect(mapWorkspaceSdkReceipt(route, evidence)).toMatchObject({ providerRequestId: 'response-fixture', usage: {
    status: 'reported', units: [
      { meter: 'input-tokens', quantity: '7' }, { meter: 'cached-input-tokens', quantity: '3' },
      { meter: 'output-tokens', quantity: '4' },
    ],
  } });
  for (const value of [undefined, { ...evidence, providerMetadata: {} },
    { ...evidence, usage: { inputTokens: 10, outputTokens: 4 } },
    { ...evidence, usage: { ...evidence.usage, inputTokens: 11 } },
    { ...evidence, usage: { ...evidence.usage, raw: { ...evidence.usage.raw, input_tokens_details: {} } } }]) {
    expect(mapWorkspaceSdkReceipt(route, value).usage).toEqual({ status: 'unknown' });
  }
});

it('uses separate real admission leases for typed steps and refuses an unapproved second dispatch', async () => {
  const fixture = await enterprisePostgres([projects]);
  const old = process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED;
  try {
    const { database } = fixture;
    const tenantId = crypto.randomUUID();
    const [project] = await database.insert(projects).values({ tenantId, name: 'Fixture', slug: 'fixture' }).returning();
    process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED = 'true';
    const rate = { credits: '0.01', usdMicros: '0.001' };
    jest.mocked(readMeteredChatSettings).mockReturnValue({ connectionId: 'connection', deployment: 'model', version: 'v1',
      rateVersion: 'r1', input: rate, cachedInput: rate, output: rate });
    jest.mocked(resolveWorkspaceFoundryConnection).mockResolvedValue({ id: 'connection', resource: 'fixture', deployment: 'model', apiKey: 'fixture' });
    const lease = () => ({ beginDispatch: jest.fn().mockResolvedValue(undefined), complete: jest.fn().mockResolvedValue(undefined),
      reconcile: jest.fn().mockResolvedValue(undefined) });
    const first = lease(), second = lease();
    const admit = jest.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    jest.mocked(createWorkspaceCapabilityAdmission).mockReturnValue(admit);
    const dispatch = jest.mocked(streamCentralSdkStep);
    dispatch.mockImplementationOnce(async function* (_model, _request, _search, internal) {
      internal?.onStepEvidence(evidence);
      yield { type: 'tool-call', id: 'call', name: 'get_project_summary', input: {} };
      yield { type: 'finished', inputTokens: 10, outputTokens: 4, reason: 'tool-calls' };
    }).mockImplementationOnce(async function* (_model, _request, _search, internal) {
      internal?.onStepEvidence(evidence);
      yield { type: 'text', text: 'Fixture answer' };
      yield { type: 'finished', inputTokens: 10, outputTokens: 4, reason: 'stop' };
    });
    const input = { database, tenantId, projectId: project.id, operationKey: 'operation-1', system: 'Fixture',
      messages: [{ role: 'user' as const, content: 'Describe the project' }], signal: new AbortController().signal,
      authorize: jest.fn().mockResolvedValue(undefined) };
    const collect = async () => { const events = []; for await (const event of streamMeteredWorkspaceTools(input)) events.push(event); return events; };
    await expect(collect()).resolves.toEqual(expect.arrayContaining([{ type: 'text', text: 'Fixture answer' }]));
    expect(admit.mock.calls[0][0].scope.idempotencyKey).toBe('operation-1');
    expect(admit.mock.calls[1][0].scope.idempotencyKey).toMatch(/^tool-continuation:/);
    expect(admit.mock.calls[1][0].messages[0].content).toContain('tool-result');
    expect(first.complete.mock.invocationCallOrder[0]).toBeLessThan(admit.mock.invocationCallOrder[1]);
    expect(first.complete).toHaveBeenCalledWith(expect.objectContaining({ receipt: mapWorkspaceSdkReceipt(route, evidence) }));
    expect(second.complete).toHaveBeenCalledTimes(1);
    expect(first.reconcile).not.toHaveBeenCalled();
    expect(second.reconcile).not.toHaveBeenCalled();
    admit.mockResolvedValueOnce(lease()).mockRejectedValueOnce(new Error('Insufficient MKredit'));
    dispatch.mockImplementationOnce(async function* (_model, _request, _search, internal) {
      internal?.onStepEvidence(evidence);
      yield { type: 'tool-call', id: 'call', name: 'get_project_summary', input: {} };
      yield { type: 'finished', inputTokens: 10, outputTokens: 4, reason: 'tool-calls' };
    });
    await expect(collect()).rejects.toThrow('Insufficient MKredit');
    expect(dispatch).toHaveBeenCalledTimes(3);
  } finally {
    if (old === undefined) delete process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED;
    else process.env.MKETY_WORKSPACE_METERED_TOOLS_ENABLED = old;
    await fixture.client.close();
  }
});
