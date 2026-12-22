import { executeAndStoreCpuRender } from './cpu-render-artifact';

const scope = {
  product: 'studio',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  operationKey: 'render-op-0001',
};
const request = {
  operation: 'trim',
  source: {
    artifactId: '44444444-4444-4444-8444-444444444444',
    revisionId: '55555555-5555-4555-8555-555555555555',
    sha256: 'a'.repeat(64),
    rightsDecisionId: '66666666-6666-4666-8666-666666666666',
    durationMs: 2000,
  },
  startMs: 0,
  endMs: 1000,
};
const signal = new AbortController().signal;

describe('executeAndStoreCpuRender', () => {
  test('stores a private immutable result after rechecking output authorization', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    const authorizeOutput = jest.fn().mockResolvedValue(undefined);
    const stored: Array<Parameters<Parameters<typeof executeAndStoreCpuRender>[2]['storeOutput']>[0]> = [];
    const storeOutput = async (input: Parameters<Parameters<typeof executeAndStoreCpuRender>[2]['storeOutput']>[0]) => {
      stored.push(input);
      return '77777777-7777-4777-8777-777777777777';
    };
    const execute = jest.fn().mockResolvedValue({
      bytes, sha256: 'b'.repeat(64), contentType: 'video/mp4', durationMs: 1000,
      version: 'cpu-processing-v1', compute: 'cpu',
    });

    const result = await executeAndStoreCpuRender(request, scope, {
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe',
        authorize: jest.fn().mockResolvedValue(undefined), readSource: jest.fn() },
      signal, authorizeOutput, storeOutput, execute,
    });

    expect(authorizeOutput).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledWith(request, expect.objectContaining({ signal }));
    expect(stored).toHaveLength(1);
    expect(stored[0]?.scope.idempotencyKey)
      .toMatch(/^studio-output:33333333-3333-4333-8333-333333333333:[a-f0-9]{64}$/);
    expect(stored[0]?.output).toEqual({ bytes, mimeType: 'video/mp4' });
    expect(result).toEqual({
      artifactId: '77777777-7777-4777-8777-777777777777',
      status: 'rights-review-required', sha256: 'b'.repeat(64), contentType: 'video/mp4',
      durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu',
    });
    expect(result).not.toHaveProperty('downloadUrl');
  });

  test('rejects revoked output authority after render and skips storage', async () => {
    const authorizeOutput = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('authorization revoked'));
    const storeOutput = jest.fn();
    const execute = jest.fn().mockResolvedValue({
      bytes: new Uint8Array([1]), sha256: 'b'.repeat(64), contentType: 'video/mp4',
      durationMs: 1000, version: 'cpu-processing-v1', compute: 'cpu',
    });

    await expect(executeAndStoreCpuRender(request, scope, {
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe',
        authorize: jest.fn().mockResolvedValue(undefined), readSource: jest.fn() },
      signal, authorizeOutput, storeOutput, execute,
    })).rejects.toThrow('authorization revoked');
    expect(storeOutput).not.toHaveBeenCalled();
  });

  test('rejects invalid scope before any worker or storage call', async () => {
    const execute = jest.fn();
    const storeOutput = jest.fn();
    await expect(executeAndStoreCpuRender(request, { ...scope, product: 'ai-workspace' }, {
      worker: { ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe',
        authorize: jest.fn(), readSource: jest.fn() },
      signal, authorizeOutput: jest.fn(), storeOutput, execute,
    })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
    expect(storeOutput).not.toHaveBeenCalled();
  });
});
