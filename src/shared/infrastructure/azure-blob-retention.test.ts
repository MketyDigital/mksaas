/** @jest-environment node */
import { createAzureBlobRetention } from './azure-blob-retention';
it('deletes only the exact verified bytes with a conditional ETag, never on mismatch', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const artifact = { revision: { product: 'studio' as const, tenantId: 'tenant', projectId: 'project', artifactId: 'asset', revisionId: 'revision' },
    storage: 'azure-blob' as const, sha256, byteLength: bytes.length, contentType: 'image/png' };
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
  const location = { account: 'fixtureaccount', container: 'private-media' };
  const purge = createAzureBlobRetention({ ...location, fetcher, getStorageToken: async () => 'fixture' });
  const signal = new AbortController().signal;
  await expect(purge(artifact, { ...location, container: 'other' }, signal)).rejects.toThrow('mismatch');
  expect(fetcher).not.toHaveBeenCalled();
  fetcher.mockResolvedValueOnce(new Response(new Uint8Array([0, 0, 0]), { headers: { etag: '"fixture"' } }));
  await expect(purge(artifact, location, signal)).rejects.toThrow('checksum');
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockResolvedValueOnce(new Response(bytes, { headers: { etag: '"fixture"' } })).mockResolvedValueOnce(new Response(null, { status: 202 }));
  await purge(artifact, location, signal);
  expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining('/private/v1/studio/tenant/project/asset/revision'),
    expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'If-Match': '"fixture"' }) }));
});
