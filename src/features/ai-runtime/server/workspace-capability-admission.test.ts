/** @jest-environment node */
import { eq } from 'drizzle-orm';

import type { Database } from '@/shared/db';
import { getRequestDatabaseContext } from '@/shared/db/request-context';
import { aiBudgetReservations, aiCreditReservations, aiRequests, productContractUsage, projects } from '@/shared/db/schema';
import { enterprisePostgres } from '@/test-utils/enterprise-postgres';

import { admitAiCommercialRequest, releaseAiCommercialRequest, settleAiCommercialRequest } from './commercial-admission';
import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import { recoverWorkspaceCapabilityAccounting } from './workspace-capability-recovery';
import { executeScopedCapability } from '../providers/capability-runtime';
import { createFoundryLanguageCapability } from '../providers/capability-transports';

let mockDatabase: Database;
jest.mock('@/shared/db/cloudflare', () => ({ get db() { return mockDatabase; } }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: () => unknown) => run() }));
jest.mock('@/features/entitlements/server/resolver', () => ({ hasEntitlement: jest.fn().mockResolvedValue(true) }));
jest.mock('./commercial-admission', () => ({
  AI_COMMERCIAL_ADMISSION_ERROR_CODES: { budgetDenied: 'AI_COMMERCIAL_ADMISSION_BUDGET_DENIED' },
  admitAiCommercialRequest: jest.fn(), settleAiCommercialRequest: jest.fn(), releaseAiCommercialRequest: jest.fn(),
}));

it('admits the exact scoped route, charges measured native-search requests, and retains unknown evidence', async () => {
  const fixture = await enterprisePostgres([projects, aiCreditReservations, aiBudgetReservations, productContractUsage]);
  try {
    mockDatabase = fixture.database;
    const tenantId = crypto.randomUUID();
    const [project] = await mockDatabase.insert(projects).values({ tenantId, slug: 'fixture', name: 'Fixture' }).returning();
    const scope = { tenantId, projectId: project.id, product: 'ai-workspace' as const };
    const route = {
      id: 'route', deployment: 'model', version: 'v1', provider: 'azure-openai', capability: 'language' as const,
      enabled: true, allowedProducts: [scope.product], billingClass: 'azure-direct' as const, nativeSearch: true,
    };
    jest.mocked(admitAiCommercialRequest).mockImplementation(async (input) => {
      const [creditReservation] = await getRequestDatabaseContext<Database>()!.insert(aiCreditReservations).values({
        tenantId, projectId: project.id, requestId: input.requestId, idempotencyKey: input.idempotencyKey,
        reservedCredits: input.reservedCredits, fingerprint: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 60_000),
      }).returning();
      return { tenantId, idempotencyKey: input.idempotencyKey, reservedCredits: input.reservedCredits,
        creditReservation: { ...creditReservation, status: 'held' }, budgetReservations: [] };
    });
    const response = (search: object) => new Response(JSON.stringify({
      id: 'response', status: 'completed',
      output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'Answer' }] }],
      usage: { input_tokens: 4, input_tokens_details: { cached_tokens: 2 }, output_tokens: 2 },
      ...search,
    }));
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(response({ tool_usage: { web_search: { num_requests: 3 } } }))
      .mockResolvedValueOnce(response({}));
    const adapter = createFoundryLanguageCapability(route, { resource: 'mkety-fixture', apiKey: 'fixture', maxSearchRequests: 3 }, fetcher);
    const meter = { credits: '0.1', usdMicros: '0.01' };
    const admit = createWorkspaceCapabilityAdmission({ tenantId, projectId: project.id, routeId: route.id,
      tariff: { rateVersion: 'r1', input: meter, cachedInput: meter, output: meter,
        nativeSearch: { maxRequests: 3, credits: '2', usdMicros: '0.5' } },
    });
    const run = (key: string) => executeScopedCapability({
      scope, routeId: route.id, billingMode: 'managed', signal: new AbortController().signal,
      resolve: async () => adapter, admit,
      request: { scope: { ...scope, idempotencyKey: key }, capability: 'language', search: 'native',
        messages: [{ role: 'user', content: 'Fixture query' }], maxOutputTokens: 10 },
    });
    await mockDatabase.insert(productContractUsage).values({
      contractId: crypto.randomUUID(), requestKey: 'studio-fixture', capability: 'image', reservedMinor: 1n,
      pricingSnapshot: { fixture: true }, reservedProviderCostUsdMicros: 10000n,
    });
    // Another product's unresolved provider hold does not deny a funded request.
    await expect(run('first')).resolves.toMatchObject({ output: { text: 'Answer' } });
    expect(jest.mocked(admitAiCommercialRequest).mock.invocationCallOrder[0]).toBeLessThan(fetcher.mock.invocationCallOrder[0]);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
      max_tool_calls: 3, store: false, tools: [{ type: 'web_search' }],
    });
    expect(settleAiCommercialRequest).toHaveBeenCalledWith(expect.objectContaining({ actualCredits: 7n }));
    await expect(run('first')).rejects.toThrow('already claimed');
    await expect(run('second')).rejects.toThrow('reconciliation');
    jest.mocked(admitAiCommercialRequest).mockRejectedValueOnce(Object.assign(new Error('Insufficient credit'), {
      code: 'AI_CREDIT_RESERVATION_INSUFFICIENT_CREDITS',
    }));
    await expect(run('unfunded')).rejects.toThrow('Insufficient credit');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(settleAiCommercialRequest).toHaveBeenCalledTimes(1);
    const rows = await mockDatabase.select().from(aiRequests).where(eq(aiRequests.tenantId, tenantId));
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'completed', settledCredits: 7n,
        providerCostMetadata: expect.objectContaining({ providerCostUsdMicros: '2' }) }),
      expect.objectContaining({ status: 'reconciliation_required',
        providerCostMetadata: expect.objectContaining({ receipt: expect.objectContaining({ usage: { status: 'unknown' } }) }) }),
      expect.objectContaining({ status: 'admission_denied' }),
    ]));

    fetcher.mockResolvedValueOnce(response({ tool_usage: { web_search: { num_requests: 3 } } }));
    jest.mocked(settleAiCommercialRequest).mockRejectedValueOnce(new Error('Interrupted settlement'));
    await expect(run('interrupted')).rejects.toThrow('Interrupted settlement');
    const interrupted = await mockDatabase.select().from(aiRequests).where(eq(aiRequests.status, 'reconciliation_required'));
    const receiptOnly = interrupted.find((row) => row.providerCostMetadata.actualCredits === undefined &&
      (row.providerCostMetadata.receipt as { usage?: { status: string } })?.usage?.status === 'reported');
    expect(receiptOnly).toBeDefined();
    await mockDatabase.update(aiRequests).set({ providerCostMetadata: {
      ...receiptOnly!.providerCostMetadata, creditReservationId: crypto.randomUUID(),
    } }).where(eq(aiRequests.id, receiptOnly!.id));
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toEqual({ workspaceSettled: 0, workspaceHeld: 1, workspaceReleased: 0, workspaceFlagged: 0 });
    await mockDatabase.update(aiRequests).set({ providerCostMetadata: {
      ...receiptOnly!.providerCostMetadata, budgetReservationIds: [crypto.randomUUID()],
    } }).where(eq(aiRequests.id, receiptOnly!.id));
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toEqual({ workspaceSettled: 0, workspaceHeld: 1, workspaceReleased: 0, workspaceFlagged: 0 });
    expect(settleAiCommercialRequest).toHaveBeenCalledTimes(2);
    await mockDatabase.update(aiRequests).set({ providerCostMetadata: receiptOnly!.providerCostMetadata })
      .where(eq(aiRequests.id, receiptOnly!.id));
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toEqual({ workspaceSettled: 1, workspaceHeld: 0, workspaceReleased: 0, workspaceFlagged: 0 });
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toEqual({ workspaceSettled: 0, workspaceHeld: 0, workspaceReleased: 0, workspaceFlagged: 0 });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(settleAiCommercialRequest).toHaveBeenCalledTimes(3);

    const hold = await admit({
      scope: { ...scope, idempotencyKey: 'abandoned' }, capability: 'language', search: 'off',
      messages: [{ role: 'user', content: 'Abandoned before dispatch' }], maxOutputTokens: 10,
    }, adapter);
    const started = await admit({
      scope: { ...scope, idempotencyKey: 'possibly-dispatched' }, capability: 'language', search: 'off',
      messages: [{ role: 'user', content: 'Dispatch ownership was recorded' }], maxOutputTokens: 10,
    }, adapter);
    await started.beginDispatch?.();
    await mockDatabase.update(aiRequests).set({ startedAt: new Date(Date.now() - 360_000) })
      .where(eq(aiRequests.status, 'authorized'));
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toMatchObject({ workspaceReleased: 1, workspaceFlagged: 1 });
    await expect(hold.beginDispatch?.()).rejects.toThrow('dispatch claim');
    expect(releaseAiCommercialRequest).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    const speechRoute = { ...route, capability: 'speech-synthesis' as const, provider: 'azure-speech', nativeSearch: false };
    const speech = createWorkspaceCapabilityAdmission({ tenantId, projectId: project.id, routeId: speechRoute.id,
      speech: { capability: 'speech-synthesis', quantity: 5, rateVersion: 'voice-r1', credits: '1', usdMicros: '0.5' } });
    const speechRequest = { capability: 'speech-synthesis' as const, scope: { ...scope, idempotencyKey: 'speech-1' },
      text: 'Hello', voice: 'en-US-JennyNeural', locale: 'en-US', format: 'wav' as const };
    const voiceHold = await speech(speechRequest, { route: speechRoute });
    await voiceHold.beginDispatch?.();
    jest.mocked(settleAiCommercialRequest).mockRejectedValueOnce(new Error('Voice settlement interrupted'));
    await expect(voiceHold.complete({ output: { capability: 'speech-synthesis', artifactIds: ['transient'] },
      receipt: { routeId: speechRoute.id, provider: speechRoute.provider, deployment: speechRoute.deployment,
        version: speechRoute.version, usage: { status: 'reported', units: [{ meter: 'speech-characters', quantity: '5' }] } } }))
      .rejects.toThrow('Voice settlement interrupted');
    await expect(recoverWorkspaceCapabilityAccounting()).resolves.toMatchObject({ workspaceSettled: 1 });
    const voiceRows = (await mockDatabase.select().from(aiRequests)).filter((item) => item.providerCostMetadata.workspaceSpeechMeter);
    expect(voiceRows).toEqual([expect.objectContaining({ status: 'completed', settledCredits: 5n,
      inputTokens: 0n, cachedInputTokens: 0n, outputTokens: 0n, providerCostMetadata: expect.objectContaining({ providerCostUsdMicros: '3' }) })]);
    await expect(speech(speechRequest, { route: speechRoute })).rejects.toThrow('already claimed');
  } finally {
    await fixture.client.close();
  }
});
