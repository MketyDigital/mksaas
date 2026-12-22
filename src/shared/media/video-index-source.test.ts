import { createHash } from 'node:crypto';

import { createVideoIndexSourceResolver } from './video-index-source';

const input = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
};
const bytes = new Uint8Array([1, 2, 3, 4]);
const revision = {
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  byteLength: bytes.byteLength,
  contentType: 'video/mp4' as const,
};

describe('createVideoIndexSourceResolver', () => {
  test('derives index scope from authorized revision and probed media', async () => {
    const authorize = jest.fn().mockResolvedValue(undefined);
    const resolveRevision = jest.fn().mockResolvedValue(revision);
    const readRevision = jest.fn().mockResolvedValue(bytes);
    const inspect = jest.fn().mockResolvedValue({ durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' });
    const resolve = createVideoIndexSourceResolver({
      version: 'indexer-v1', authorize, resolveRevision, readRevision, inspect,
    });

    await expect(resolve(input, new AbortController().signal)).resolves.toEqual({
      product: 'studio',
      ...input,
      revisionId: revision.revisionId,
      rightsDecisionId: revision.rightsDecisionId,
      sourceSha256: revision.sha256,
      sourceDurationMs: 1234,
      preset: 'standard-video',
      version: 'indexer-v1',
    });
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(readRevision).toHaveBeenCalledWith({ ...input, ...revision }, expect.any(AbortSignal));
    expect(inspect).toHaveBeenCalledWith(bytes, 'video/mp4', expect.any(AbortSignal));
  });

  test('rejects corrupt bytes before probing or returning an Indexer scope', async () => {
    const inspect = jest.fn();
    const resolve = createVideoIndexSourceResolver({
      version: 'indexer-v1',
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveRevision: jest.fn().mockResolvedValue(revision),
      readRevision: jest.fn().mockResolvedValue(new Uint8Array([9])),
      inspect,
    });
    await expect(resolve(input, new AbortController().signal)).rejects.toThrow('integrity');
    expect(inspect).not.toHaveBeenCalled();
  });

  test('rechecks rights after inspection and rejects revocation', async () => {
    const authorize = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('rights revoked'));
    const resolve = createVideoIndexSourceResolver({
      version: 'indexer-v1',
      authorize,
      resolveRevision: jest.fn().mockResolvedValue(revision),
      readRevision: jest.fn().mockResolvedValue(bytes),
      inspect: jest.fn().mockResolvedValue({ durationMs: 1234, preset: 'standard-video', version: 'cpu-probe-v1' }),
    });
    await expect(resolve(input, new AbortController().signal)).rejects.toThrow('rights revoked');
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  test('rejects a provider preset that does not match the inspected source type', async () => {
    const resolve = createVideoIndexSourceResolver({
      version: 'indexer-v1',
      authorize: jest.fn().mockResolvedValue(undefined),
      resolveRevision: jest.fn().mockResolvedValue(revision),
      readRevision: jest.fn().mockResolvedValue(bytes),
      inspect: jest.fn().mockResolvedValue({ durationMs: 1234, preset: 'standard-audio' }),
    });
    await expect(resolve(input, new AbortController().signal)).rejects.toThrow('preset mismatch');
  });
});
