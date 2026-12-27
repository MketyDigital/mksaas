/** @jest-environment node */
import { NextRequest } from 'next/server';
import { createHash } from 'node:crypto';

import { GET, HEAD } from './route';

const mockDatabase = jest.fn();
const mockRead = jest.fn();
const mockSession = jest.fn();
const mockFindReady = jest.fn();
jest.mock('@/features/product-contracts/server/service', () => ({
  createProductContractService: () => ({ access: async () => ({ capabilities: ['media-delivery'], rateVersion: 'r1' }) }),
}));
jest.mock('@/features/product-contracts/server/studio-identity', () => ({ studioOrigin: 'https://studio.mkety.com', studioCookie: '__Host-mkety_studio' }));
jest.mock('@/features/product-contracts/server/studio-work-authorization', () => ({
  createStudioWorkAuthorizer: ({ database }: { database: { open: boolean } }) => async () => {
    if (!database.open) throw new Error('closed database');
  },
}));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (run: unknown) => mockDatabase(run) }));
jest.mock('@/shared/infrastructure/azure-storage-identity', () => ({ createAzureStorageTokenSource: jest.fn() }));
jest.mock('@/shared/infrastructure/postgres-artifact-index', () => ({ createPostgresArtifactIndex: () => ({ findReady: mockFindReady }) }));
jest.mock('@/shared/infrastructure/studio-verified-range', () => ({
  ...jest.requireActual('@/shared/infrastructure/studio-verified-range'),
  readAzureStudioVerifiedRange: (input: unknown) => mockRead(input),
}));

it('gates attachment downloads separately and streams a partial attachment after admission closes', async () => {
  const set = ['MKETY_STUDIO_MEDIA_DELIVERY_ENABLED', 'MKETY_STUDIO_VIDEO_MEDIA_ENABLED', 'MKETY_STUDIO_AUTH_ENABLED'];
  const download = 'MKETY_STUDIO_STREAM_DOWNLOAD_ENABLED';
  const preview = 'MKETY_STUDIO_RANGE_MEDIA_ENABLED';
  const keys = [...set, download, preview, 'MKETY_SHARED_JOB_BLOB_ACCOUNT', 'MKETY_SHARED_JOB_BLOB_CONTAINER'];
  const prior = keys.map(key => process.env[key]);
  const ids = Object.fromEntries(['tenantId', 'projectId', 'engagementId', 'contractId', 'artifactId'].map(key => [key, crypto.randomUUID()]));
  const hash = (data: string) => createHash('sha256').update(data).digest('hex');
  const sha256 = hash('abc');
  const manifest = { version: 2, contentType: 'video/mp4', byteLength: 3, sha256, chunkSha256: [sha256] };
  const request = (mode: string, site = 'same-origin', rangeHeaders: Record<string, string> = { range: 'bytes=1-2' }) => new NextRequest('https://studio.mkety.com/api/studio/media/range?' + new URLSearchParams(ids) + mode, {
    headers: { cookie: '__Host-mkety_studio=fixture', 'sec-fetch-site': site, ...rangeHeaders },
  });
  const contexts: { open: boolean }[] = [];
  mockDatabase.mockImplementation(async run => {
    const database = { open: true, select: () => ({ from: () => ({ where: () => ({ limit: mockSession }) }) }) };
    contexts.push(database);
    try { return await run(database); } finally { database.open = false; }
  });
  const artifact = { revision: { revisionId: 'fixture' }, storage: 'azure-blob', contentType: 'video/mp4', byteLength: 3, sha256 };
  mockFindReady.mockResolvedValue(artifact);
  mockSession.mockResolvedValue([{ manifest, manifestSha256: hash(JSON.stringify(manifest)) }]);
  mockRead.mockImplementation(async () => {
    expect(contexts.every(context => !context.open)).toBe(true);
    return new Uint8Array([98, 99]).buffer;
  });
  try {
    set.forEach(key => { process.env[key] = 'true'; });
    delete process.env[download];
    delete process.env[preview];
    expect((await GET(request('&download=1'))).status).toBe(404);
    process.env[download] = 'true';
    process.env.MKETY_SHARED_JOB_BLOB_ACCOUNT = 'fixture';
    process.env.MKETY_SHARED_JOB_BLOB_CONTAINER = 'media';
    expect((await GET(request(''))).status).toBe(404);
    expect((await GET(request('&download=1', 'same-site'))).status).toBe(404);
    expect(mockDatabase).not.toHaveBeenCalled();
    const response = await GET(request('&download=1'));
    expect(response.status).toBe(206);
    expect(response.headers.get('content-disposition')).toBe(`attachment; filename="studio-${ids.artifactId}.mp4"`);
    expect(response.headers.get('content-range')).toBe('bytes 1-2/3');
    expect(response.headers.get('content-length')).toBe('2');
    expect(mockRead).not.toHaveBeenCalled();
    expect(await response.text()).toBe('bc');
    expect(contexts.map(context => context.open)).toEqual([false, false, false]);
    expect((await GET(request('&download=1', 'same-origin', { range: 'bytes=3-', 'if-range': `"${sha256}"` }))).status).toBe(416);

    const fixedLength = jest.fn((length: number) => {
      expect(contexts.every(context => !context.open)).toBe(true);
      expect(length).toBe(3);
      return new TransformStream<Uint8Array, Uint8Array>();
    });
    Reflect.set(globalThis, 'FixedLengthStream', fixedLength);
    try {
      const reads = mockRead.mock.calls.length;
      const metadata = await HEAD(request('&download=1'));
      expect(metadata.status).toBe(200);
      expect(metadata.body).toBeNull();
      expect(metadata.headers.get('content-length')).toBe('3');
      expect(metadata.headers.get('etag')).toBe(`"${sha256}"`);
      expect(metadata.headers.has('content-range')).toBe(false);
      expect(mockRead).toHaveBeenCalledTimes(reads);
      expect(fixedLength).not.toHaveBeenCalled();
      mockRead.mockImplementationOnce(async () => new Uint8Array([97, 98, 99]).buffer);
      const full = await GET(request('&download=1', 'same-origin', { range: 'bytes=1-2', 'if-range': '"stale"' }));
      expect(fixedLength).toHaveBeenCalledTimes(1);
      expect(full.status).toBe(200);
      expect(full.headers.get('etag')).toBe(`"${sha256}"`);
      expect(full.headers.get('content-length')).toBe('3');
      expect(full.headers.has('content-range')).toBe(false);
      expect(await full.text()).toBe('abc');
    } finally {
      Reflect.deleteProperty(globalThis, 'FixedLengthStream');
    }

    mockFindReady.mockResolvedValueOnce(artifact).mockResolvedValueOnce(artifact)
      .mockResolvedValueOnce({ ...artifact, storage: 'cloudflare-r2' });
    const changed = await GET(request('&download=1'));
    expect(changed.status).toBe(206);
    await expect(changed.arrayBuffer()).rejects.toThrow('Studio download interrupted');
  } finally {
    keys.forEach((key, index) => { if (prior[index] === undefined) delete process.env[key]; else process.env[key] = prior[index]; });
  }
});
