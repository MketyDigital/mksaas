/** @jest-environment node */
import { createPrivateArtifactUploads } from './private-artifact-uploads';
import type { PrivateArtifact } from './private-artifacts';

const scope = { product: 'studio' as const, tenantId: 'tenant-a', projectId: 'project-a', idempotencyKey: 'upload-a' };
const metadata = { byteLength: 5, sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', contentType: 'audio/wav' };
const artifact: PrivateArtifact = {
  ...metadata, storage: 'azure-blob', revision: { ...scope, artifactId: 'artifact-a', revisionId: 'revision-a' },
};
const signal = new AbortController().signal;

function fixture() {
  const bytes = new TextEncoder().encode('hello').buffer;
  const index = {
    findReady: jest.fn(), findUpload: jest.fn(),
    reserveOutput: jest.fn().mockResolvedValue(artifact),
    markReady: jest.fn().mockResolvedValue(undefined),
  };
  const store = {
    provider: 'azure-blob' as const,
    putIfAbsent: jest.fn().mockResolvedValue('created'),
    verify: jest.fn().mockResolvedValue(undefined),
    read: jest.fn(),
  };
  const uploads = createPrivateArtifactUploads({ index, stores: new Map([[store.provider, store]]), signers: new Map(), active: store.provider });
  return { bytes, index, store, uploads };
}

it('reuses the owned buffer and verifies the stored revision before marking ready', async () => {
  const { bytes, index, store, uploads } = fixture();
  await expect(uploads.uploadBuffered(scope, metadata, bytes, signal)).resolves.toEqual({ artifactId: 'artifact-a' });
  expect(store.putIfAbsent.mock.calls[0][1].buffer).toBe(bytes);
  expect(index.reserveOutput).toHaveBeenCalledWith({ ...scope, idempotencyKey: 'client-upload:upload-a' }, { ...metadata, storage: 'azure-blob' }, signal);
  expect(store.verify).toHaveBeenCalledWith('private/v1/studio/tenant-a/project-a/artifact-a/revision-a', artifact, signal);
  expect(store.verify.mock.invocationCallOrder[0]).toBeLessThan(index.markReady.mock.invocationCallOrder[0]);
});

it('rejects invalid bytes and oversized metadata before any reservation or storage write', async () => {
  const { bytes, index, store, uploads } = fixture();
  await expect(uploads.uploadBuffered(scope, { ...metadata, sha256: 'a'.repeat(64) }, bytes, signal)).rejects.toThrow('checksum');
  await expect(uploads.uploadBuffered(scope, { ...metadata, byteLength: 8_000_001 }, bytes, signal)).rejects.toThrow('bounded');
  expect(index.reserveOutput).not.toHaveBeenCalled();
  expect(store.putIfAbsent).not.toHaveBeenCalled();
});

it('does not mark an unverified upload ready, including through the existing stream path', async () => {
  const { bytes, index, store, uploads } = fixture();
  store.verify.mockRejectedValueOnce(new Error('checksum mismatch'));
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new Uint8Array(bytes)); controller.close();
  } });
  await expect(uploads.uploadThroughServer(scope, metadata, body, signal)).rejects.toThrow('checksum');
  expect(index.markReady).not.toHaveBeenCalled();
});

it('extends only Studio uploads behind the explicit gate, keeping the old ceiling otherwise', async () => {
  const key = 'MKETY_STUDIO_EXTENDED_UPLOADS_ENABLED';
  const previous = process.env[key];
  const { index, store, uploads } = fixture();
  const bytes = new Uint8Array(8_000_001);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const large = { ...metadata, byteLength: bytes.byteLength, sha256 };
  const reserved = { ...artifact, ...large };
  try {
    delete process.env[key];
    await expect(uploads.uploadBuffered(scope, large, bytes.buffer, signal)).rejects.toThrow('bounded');
    expect(index.reserveOutput).not.toHaveBeenCalled();
    process.env[key] = 'true';
    await expect(uploads.uploadBuffered({ ...scope, product: 'ai-workspace' }, large, bytes.buffer, signal)).rejects.toThrow('bounded');
    index.reserveOutput.mockResolvedValueOnce(reserved);
    await expect(uploads.uploadBuffered(scope, large, bytes.buffer, signal)).resolves.toEqual({ artifactId: 'artifact-a' });
    expect(store.putIfAbsent.mock.calls[0][1].buffer).toBe(bytes.buffer);
    await expect(uploads.uploadBuffered(scope, { ...large, byteLength: 24_000_001 }, bytes.buffer, signal)).rejects.toThrow('bounded');
    expect(index.reserveOutput).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
