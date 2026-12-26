/** @jest-environment node */
import type { Database } from '@/shared/db';

import { createStudioPrivateMedia } from './studio-private-media';

const mockGetToken = jest.fn();
jest.mock('@azure/identity', () => ({ ManagedIdentityCredential: jest.fn(() => ({ getToken: mockGetToken })) }));
jest.mock('./private-media-capabilities', () => ({ createPrivateMediaCapabilities: jest.fn(() => ({ media: jest.fn() })) }));

it('requires private shared Blob configuration and rejects public or inaccessible containers', async () => {
  const flags = ['MKETY_SHARED_JOB_BLOB_ACCOUNT', 'MKETY_SHARED_JOB_BLOB_CONTAINER', 'MKETY_STUDIO_STORAGE_CLIENT_ID', 'MKETY_STUDIO_STORAGE_AUTH_MODE', 'MKETY_STUDIO_STORAGE_TENANT_ID', 'MKETY_STUDIO_STORAGE_CLIENT_SECRET'];
  const previous = flags.map((key) => process.env[key]);
  try {
    flags.forEach((key) => delete process.env[key]);
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
    const database = {} as Database;
    expect(() => createStudioPrivateMedia(database, fetcher)).toThrow('configuration');
    process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT = 'fixtureaccount';
    process.env.MKETY_SHARED_JOB_BLOB_CONTAINER = 'private-media';
    process.env.MKETY_STUDIO_STORAGE_CLIENT_ID = 'invalid';
    expect(() => createStudioPrivateMedia(database, fetcher)).toThrow('identity unavailable');
    delete process.env.MKETY_STUDIO_STORAGE_CLIENT_ID;
    const media = createStudioPrivateMedia(database, fetcher);
    expect(mockGetToken).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    mockGetToken.mockResolvedValue({ token: 'fixture-token' });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 200, headers: { 'x-ms-blob-public-access': 'blob' } }));
    await expect(media.prepare(signal)).rejects.toThrow('private container');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(media.prepare(signal)).rejects.toThrow('private container');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(media.prepare(signal)).resolves.toBeUndefined();
    expect(mockGetToken).toHaveBeenCalledWith('https://storage.azure.com/.default', { abortSignal: signal });
    expect(fetcher).toHaveBeenCalledWith('https://fixtureaccount.blob.core.windows.net/private-media?restype=container',
      expect.objectContaining({ method: 'HEAD', redirect: 'error', signal, headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' }) }));
  } finally {
    flags.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
  }
});
