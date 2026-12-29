import { createStudioVideoAnalysisService } from './studio-video-analysis-service';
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
const command = {
  tenantId: scope.tenantId,
  projectId: scope.projectId,
  contractId: scope.contractId,
  artifactId: scope.artifactId,
  operationKey: 'analysis-op-0001',
  question: 'Summarize the scene changes.',
};
const signal = new AbortController().signal;

describe('createStudioVideoAnalysisService', () => {
  test('does not explain before on-demand indexing completes', async () => {
    const resolveSource = jest.fn().mockResolvedValue(scope);
    const advance = jest.fn().mockResolvedValue({ state: 'pending' });
    const explain = jest.fn();
    const run = createStudioVideoAnalysisService({ resolveSource, advance, explain });

    await expect(run(command, signal)).resolves.toEqual({ state: 'pending' });
    expect(resolveSource).toHaveBeenCalledWith({
      tenantId: scope.tenantId, projectId: scope.projectId, contractId: scope.contractId, artifactId: scope.artifactId,
    }, signal);
    expect(advance).toHaveBeenCalledWith(scope, signal);
    expect(explain).not.toHaveBeenCalled();
  });

  test.each(['pending', 'failed'] as const)('does not index or explain while source probing is %s', async (state) => {
    const advance = jest.fn();
    const explain = jest.fn();
    const run = createStudioVideoAnalysisService({
      resolveSource: jest.fn().mockResolvedValue({ state }),
      advance,
      explain,
    });

    await expect(run(command, signal)).resolves.toEqual({ state });
    expect(advance).not.toHaveBeenCalled();
    expect(explain).not.toHaveBeenCalled();
  });

  test('forwards bounded completed evidence to the central explanation capability with operation identity', async () => {
    const evidence = {
      sourceSha256: scope.sourceSha256, sourceDurationMs: scope.sourceDurationMs, preset: scope.preset,
      version: scope.version, transcript: [{ startMs: 0, endMs: 1000, text: 'A red car passes.' }], observations: [],
    };
    const explain = jest.fn().mockResolvedValue({ text: 'One scene is indexed.', citations: [] });
    const run = createStudioVideoAnalysisService({
      resolveSource: jest.fn().mockResolvedValue(scope),
      advance: jest.fn().mockResolvedValue({ state: 'completed', evidence }),
      explain,
    });

    await expect(run(command, signal)).resolves.toMatchObject({ state: 'completed', answer: 'One scene is indexed.' });
    expect(explain).toHaveBeenCalledWith(expect.objectContaining({
      scope,
      operationKey: command.operationKey,
      messages: expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: expect.stringContaining('A red car passes.') }),
      ]),
    }), signal);
  });

  test('rejects customer supplied cache fields through strict command validation', async () => {
    const resolveSource = jest.fn();
    const run = createStudioVideoAnalysisService({
      resolveSource,
      advance: jest.fn(),
      explain: jest.fn(),
    });
    await expect(run({ ...command, sourceSha256: scope.sourceSha256 }, signal)).rejects.toThrow();
    expect(resolveSource).not.toHaveBeenCalled();
  });

  test('rejects server resolved scope outside the requested artifact before indexing', async () => {
    const advance = jest.fn();
    const run = createStudioVideoAnalysisService({
      resolveSource: jest.fn().mockResolvedValue({ ...scope, artifactId: '77777777-7777-4777-8777-777777777777' }),
      advance,
      explain: jest.fn(),
    });
    await expect(run(command, signal)).rejects.toThrow('outside the requested contract scope');
    expect(advance).not.toHaveBeenCalled();
  });
});
