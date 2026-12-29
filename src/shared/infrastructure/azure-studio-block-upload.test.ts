/** @jest-environment node */
import { createHash } from 'node:crypto';

import { createAzureStudioBlockUpload } from './azure-studio-block-upload';
import type { PrivateArtifact } from './private-artifacts';

const bytes = new TextEncoder().encode('hello');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const artifact: PrivateArtifact = { revision: { product: 'studio', tenantId: 'tenant-a', projectId: 'project-a',
  artifactId: 'artifact-a', revisionId: 'revision-a' }, storage: 'azure-blob', sha256, byteLength: 5, contentType: 'image/png' };
const manifest = { byteLength: 5, sha256, chunkSha256: [sha256] };
const signal = new AbortController().signal;
it('writes only the verified deterministic block and conditionally commits the ordered manifest', async () => {
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>().mockImplementation(async () => new Response(null, { status: 201 }));
  const blocks = createAzureStudioBlockUpload({ account: 'fixture', container: 'media', getStorageToken: async () => 'fixture-token', fetcher });
  await expect(blocks.stage(artifact, manifest, 1, bytes.buffer, signal)).rejects.toThrow('block');
  await expect(blocks.stage(artifact, { ...manifest, chunkSha256: ['a'.repeat(64)] }, 0, bytes.buffer, signal)).rejects.toThrow('checksum');
  expect(fetcher).not.toHaveBeenCalled();
  await blocks.stage(artifact, manifest, 0, bytes.buffer, signal);
  await blocks.stage(artifact, manifest, 0, bytes.buffer, signal);
  expect(fetcher.mock.calls[0][0]).toBe(fetcher.mock.calls[1][0]);
  expect(String(fetcher.mock.calls[0][0])).toContain('/private/v1/studio/tenant-a/project-a/artifact-a/revision-a?comp=block&blockid=');
  expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'PUT', redirect: 'error', headers: { 'Content-MD5': createHash('md5').update(bytes).digest('base64') } });
  await expect(blocks.commit(artifact, manifest, signal)).resolves.toBe('created');
  expect(fetcher.mock.calls[2][1]).toMatchObject({ headers: { 'If-None-Match': '*', 'x-ms-blob-content-type': 'image/png' },
    body: '<?xml version="1.0" encoding="utf-8"?><BlockList><Uncommitted>' + btoa('mkety-v1-00') + '</Uncommitted></BlockList>' });
  fetcher.mockResolvedValueOnce(new Response(null, { status: 412 }));
  await expect(blocks.commit(artifact, manifest, signal)).resolves.toBe('exists');
});
