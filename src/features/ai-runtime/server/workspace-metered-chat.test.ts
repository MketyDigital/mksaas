/** @jest-environment node */
import { resolveWorkspaceFoundryConnection } from './provider-connections';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import { runWorkspaceMeteredChat } from './workspace-metered-chat';
import { executeScopedCapability } from '../providers/capability-runtime';

jest.mock('./provider-connections', () => ({ resolveWorkspaceFoundryConnection: jest.fn() }));
jest.mock('./workspace-capability-admission', () => ({ createWorkspaceCapabilityAdmission: jest.fn() }));
jest.mock('../providers/capability-runtime', () => ({ executeScopedCapability: jest.fn() }));

it('requires a pinned connection and returns only customer-safe output', async () => {
  const flag = process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED;
  const policy = process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY;
  const sharedLimit = process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
  const connectionId = crypto.randomUUID();
  const input = { tenantId: 'tenant', projectId: 'project', operationKey: 'operation',
    system: 'Fixture instructions', messages: [{ role: 'user' as const, content: 'Fixture prompt' }],
    nativeSearch: true, signal: new AbortController().signal };
  const meter = { credits: '0.01', usdMicros: '0.001' };
  try {
    delete process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED;
    await expect(runWorkspaceMeteredChat(input)).rejects.toThrow('unavailable');
    expect(resolveWorkspaceFoundryConnection).not.toHaveBeenCalled();
    process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED = 'true';
    process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY = JSON.stringify({
      connectionId, deployment: 'model', version: 'v1', rateVersion: 'r1', dailyProviderLimitUsdMicros: '5000',
      input: meter, cachedInput: meter, output: meter, nativeSearch: { ...meter, maxRequests: 3 },
    });
    delete process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
    await expect(runWorkspaceMeteredChat(input)).rejects.toThrow('unavailable');
    expect(resolveWorkspaceFoundryConnection).not.toHaveBeenCalled();
    process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS = '10000';
    const connection = { id: connectionId, resource: 'mkety-fixture', deployment: 'model', apiKey: 'fixture' };
    jest.mocked(resolveWorkspaceFoundryConnection).mockResolvedValueOnce({ ...connection, deployment: 'unpriced' });
    await expect(runWorkspaceMeteredChat(input)).rejects.toThrow('approved pricing');
    expect(executeScopedCapability).not.toHaveBeenCalled();
    jest.mocked(resolveWorkspaceFoundryConnection).mockResolvedValueOnce(connection);
    jest.mocked(executeScopedCapability).mockResolvedValueOnce({
      output: { capability: 'language', text: 'Answer', citations: [] },
      receipt: { routeId: connectionId, provider: 'azure-openai', deployment: 'model', version: 'v1', usage: { status: 'unknown' } },
    });
    await expect(runWorkspaceMeteredChat(input)).resolves.toEqual({ answer: 'Answer', citations: [] });
    expect(createWorkspaceCapabilityAdmission).toHaveBeenCalledWith(expect.objectContaining({
      routeId: connectionId, dailyProviderLimitUsdMicros: 5000n,
    }));
    expect(executeScopedCapability).toHaveBeenCalledWith(expect.objectContaining({
      routeId: connectionId, billingMode: 'managed', request: expect.objectContaining({ search: 'native' }),
    }));
  } finally {
    if (flag === undefined) delete process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED;
    else process.env.MKETY_WORKSPACE_METERED_CHAT_ENABLED = flag;
    if (policy === undefined) delete process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY;
    else process.env.MKETY_WORKSPACE_METERED_LANGUAGE_POLICY = policy;
    if (sharedLimit === undefined) delete process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS;
    else process.env.MKETY_SHARED_CAPABILITY_PROVIDER_LIMIT_USD_MICROS = sharedLimit;
  }
});
