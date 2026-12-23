/** @jest-environment node */
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';

import { createAzureBlobArtifactContent } from './azure-blob-artifact-content';
import { createPrivateArtifactContent, type PrivateObjectContent } from './private-artifact-content';
import type { PrivateArtifact } from './private-artifacts';
import { createR2ArtifactContent } from './r2-artifact-content';

const scope = { product: 'studio' as const, tenantId: 'tenant-a', projectId: 'project-a', idempotencyKey: 'run-1' };
const revision = { ...scope, artifactId: 'audio-a', revisionId: 'revision-a' };
const signal = new AbortController().signal;
const bytes = new TextEncoder().encode('hello');
const key = 'private/v1/studio/tenant-a/project-a/audio-a/revision-a';
const artifact: PrivateArtifact = {
  revision,
  storage: 'cloudflare-r2',
  byteLength: 5,
  contentType: 'audio/wav',
  sha256: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824',
};

function fixture() {
  const store: PrivateObjectContent & { read: jest.Mock; putIfAbsent: jest.Mock } = {
    provider: 'cloudflare-r2',
    read: jest.fn().mockResolvedValue(bytes.buffer),
    putIfAbsent: jest.fn().mockResolvedValue('exists'),
  };
  const index = {
    findReady: jest.fn().mockResolvedValue(artifact),
    reserveOutput: jest.fn().mockResolvedValue(artifact),
    markReady: jest.fn().mockResolvedValue(undefined),
  };
  return {
    index,
    store,
    content: createPrivateArtifactContent({ index, stores: new Map([[store.provider, store]]), active: 'azure-blob' }),
  };
}

it('verifies the existing bytes and original store when resuming a reserved output', async () => {
  const { index, store, content } = fixture();
  await expect(content.store(scope, { bytes, mimeType: 'audio/wav' }, signal)).resolves.toBe('audio-a');
  expect(index.reserveOutput).toHaveBeenCalledWith(scope, expect.objectContaining({ storage: 'azure-blob' }), signal);
  expect(store.putIfAbsent).toHaveBeenCalledWith(key, bytes, 'audio/wav', signal);
  expect(store.read).toHaveBeenCalledWith(key, 5, signal);
  expect(index.markReady).toHaveBeenCalledWith(artifact, signal);
});

it('blocks a cross-project lookup and never marks corrupted output ready', async () => {
  const { index, store, content } = fixture();
  await expect(content.resolve({ ...scope, projectId: 'project-b' }, 'audio-a', signal)).rejects.toThrow('scope');
  expect(store.read).not.toHaveBeenCalled();
  store.read.mockResolvedValueOnce(new TextEncoder().encode('hallo').buffer);
  await expect(content.store(scope, { bytes, mimeType: 'audio/wav' }, signal)).rejects.toThrow('checksum');
  expect(index.markReady).not.toHaveBeenCalled();
});

it('uses a conditional R2 put and cancels an oversized read', async () => {
  const cancel = jest.fn();
  const send = jest
    .fn()
    .mockRejectedValueOnce({ $metadata: { httpStatusCode: 412 } })
    .mockResolvedValueOnce({
      Body: {
        transformToWebStream: () =>
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes);
            },
            cancel,
          }),
      },
    });
  const store = createR2ArtifactContent({ send }, 'private-bucket');
  await expect(store.putIfAbsent(key, bytes, 'audio/wav', signal)).resolves.toBe('exists');
  expect(send.mock.calls[0][0]).toBeInstanceOf(PutObjectCommand);
  expect(send.mock.calls[0][0].input).toMatchObject({ Bucket: 'private-bucket', Key: key, IfNoneMatch: '*' });
  await expect(store.read(key, 4, signal)).rejects.toThrow('read limit');
  expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
  expect(cancel).toHaveBeenCalledTimes(1);
  send.mockResolvedValueOnce({ Body: { transformToWebStream: () => new Response(bytes).body } });
  await expect(store.verify!(key, artifact, signal)).resolves.toBeUndefined();
});

it('uses the configured Azure container, conditional writes and bounded reads', async () => {
  const fetcher = jest
    .fn<Promise<Response>, Parameters<typeof fetch>>()
    .mockResolvedValueOnce(new Response(null, { status: 201 }))
    .mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Length': '5' } }));
  const store = createAzureBlobArtifactContent({
    account: 'mketyfixture',
    container: 'private-media',
    getStorageToken: async () => 'fixture-token',
    fetcher,
  });
  await expect(store.putIfAbsent(key, bytes, 'audio/wav', signal)).resolves.toBe('created');
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    'https://mketyfixture.blob.core.windows.net/private-media/' + key,
    expect.objectContaining({
      method: 'PUT',
      redirect: 'error',
      headers: expect.objectContaining({ 'If-None-Match': '*', 'x-ms-blob-type': 'BlockBlob' }),
    }),
  );
  await expect(store.read(key, 5, signal)).resolves.toEqual(bytes.buffer);
  await expect(store.read('../other-container', 5, signal)).rejects.toThrow('key');
  expect(fetcher).toHaveBeenCalledTimes(2);
  fetcher.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 2));
      controller.enqueue(bytes.slice(2));
      controller.close();
    },
  })));
  await expect(store.verify!(key, artifact, signal)).resolves.toBeUndefined();
  fetcher.mockResolvedValueOnce(new Response(new TextEncoder().encode('hallo')));
  await expect(store.verify!(key, artifact, signal)).rejects.toThrow('checksum');
});


it('rejects unapproved non-media artifact types', async () => {
  const { index, store, content } = fixture();
  await expect(content.store(scope, { bytes, mimeType: 'application/zip' }, signal)).rejects.toThrow('invalid');
  await expect(content.store(scope, { bytes, mimeType: 'text/plain' }, signal)).rejects.toThrow('invalid');
  expect(index.reserveOutput).not.toHaveBeenCalled();
  expect(store.putIfAbsent).not.toHaveBeenCalled();
});

it('stores a builder ZIP only behind the sandbox task API flag', async () => {
  const previous = process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED;
  const zip = new TextEncoder().encode('builder archive');
  const builderArtifact: PrivateArtifact = {
    revision: {
      product: 'ai-workspace', tenantId: 'tenant-a', projectId: 'project-a',
      artifactId: 'builder-a', revisionId: 'builder-revision-a',
    },
    storage: 'azure-blob',
    byteLength: zip.byteLength,
    contentType: 'application/zip',
    sha256: 'b136adcac7b8f219c1b415741e9285aa055a9223fb3a3d67ced797d8e7f702e2',
  };
  const store: PrivateObjectContent & { read: jest.Mock; putIfAbsent: jest.Mock } = {
    provider: 'azure-blob',
    read: jest.fn().mockResolvedValue(zip.buffer),
    putIfAbsent: jest.fn().mockResolvedValue('created'),
  };
  const index = {
    findReady: jest.fn().mockResolvedValue(builderArtifact),
    reserveOutput: jest.fn().mockResolvedValue(builderArtifact),
    markReady: jest.fn().mockResolvedValue(undefined),
  };
  const content = createPrivateArtifactContent({ index, stores: new Map([[store.provider, store]]), active: 'azure-blob' });
  const builderScope = {
    product: 'ai-workspace' as const, tenantId: 'tenant-a', projectId: 'project-a',
    idempotencyKey: 'workspace-builder-source:' + 'b'.repeat(64),
  };
  try {
    delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED;
    await expect(content.store(builderScope, { bytes: zip, mimeType: 'application/zip' }, signal)).rejects.toThrow('invalid');
    process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED = 'true';
    await expect(content.store(builderScope, { bytes: zip, mimeType: 'application/zip' }, signal)).resolves.toBe('builder-a');
    expect(index.reserveOutput).toHaveBeenCalledWith(builderScope, expect.objectContaining({ contentType: 'application/zip' }), signal);
    expect(store.putIfAbsent).toHaveBeenCalledWith(
      'private/v1/ai-workspace/tenant-a/project-a/builder-a/builder-revision-a', zip, 'application/zip', signal,
    );
  } finally {
    if (previous === undefined) delete process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED;
    else process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED = previous;
  }
});
