import { createStudioVideoAnalysisExplainer } from './studio-video-analysis-explainer';
import type { VideoIndexScope } from './video-index-lifecycle';

const scope: VideoIndexScope = {
  product: 'studio',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sourceSha256: 'a'.repeat(64),
  sourceDurationMs: 2000,
  preset: 'standard-video',
  version: 'indexer-v1',
};
const messages = [
  { role: 'system' as const, content: 'Explain only the supplied evidence.' },
  { role: 'user' as const, content: '{"question":"Describe the scene."}' },
];

describe('createStudioVideoAnalysisExplainer', () => {
  test('uses the central language capability with server scope and operation identity', async () => {
    const runtime = jest.fn().mockResolvedValue({
      output: { capability: 'language', text: 'A scene changes at 1000 ms.', citations: [] },
      receipt: { routeId: 'route-1', provider: 'azure-openai', deployment: 'deployment-1', version: 'v1', usage: { status: 'unknown' } },
    });
    const signal = new AbortController().signal;
    const explain = createStudioVideoAnalysisExplainer({
      runtime: runtime as never,
      engagementId: '77777777-7777-4777-8777-777777777777',
    });

    await expect(explain({ scope, messages, operationKey: 'analysis-op-0001' }, signal)).resolves.toEqual({
      text: 'A scene changes at 1000 ms.',
      citations: [],
    });
    expect(runtime).toHaveBeenCalledWith(expect.objectContaining({
      contractId: scope.contractId,
      engagementId: '77777777-7777-4777-8777-777777777777',
      scope: { product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId },
      request: expect.objectContaining({
        capability: 'language',
        scope: { product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId, idempotencyKey: 'analysis-op-0001' },
        messages,
        search: 'off',
      }),
      signal,
    }));
  });

  test('rejects a non-Studio scope and does not dispatch', async () => {
    const runtime = jest.fn();
    const explain = createStudioVideoAnalysisExplainer({
      runtime: runtime as never,
      engagementId: '77777777-7777-4777-8777-777777777777',
    });
    await expect(explain({
      scope: { ...scope, product: 'factsport-tv' } as VideoIndexScope, messages, operationKey: 'analysis-op-0001',
    }, new AbortController().signal)).rejects.toThrow('scope unavailable');
    expect(runtime).not.toHaveBeenCalled();
  });

  test('rejects a non-language runtime result', async () => {
    const runtime = jest.fn().mockResolvedValue({
      output: { capability: 'transcription', text: 'wrong route', segments: [] },
      receipt: { routeId: 'route-1', provider: 'azure-speech', deployment: 'deployment-1', version: 'v1', usage: { status: 'unknown' } },
    });
    const explain = createStudioVideoAnalysisExplainer({
      runtime: runtime as never,
      engagementId: '77777777-7777-4777-8777-777777777777',
    });
    await expect(explain({ scope, messages, operationKey: 'analysis-op-0001' },
      new AbortController().signal)).rejects.toThrow('capability unavailable');
  });
});
