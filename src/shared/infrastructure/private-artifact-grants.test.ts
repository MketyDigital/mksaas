/** @jest-environment node */
import { S3Client } from '@aws-sdk/client-s3';

import { createAzureBlobDelegationKeySource, createAzureBlobReadSigner } from './azure-blob-artifact-grants';
import { grantPrivateArtifactRead } from './private-artifact-grants';
import type { PrivateArtifact } from './private-artifacts';
import { createR2ArtifactReadSigner, createR2ArtifactUploadSigner } from './r2-artifact-grants';

const scope = { product: 'studio' as const, tenantId: 'tenant-a', projectId: 'project-a' };
const artifactId = '00000000-0000-4000-8000-000000000001';
const artifact: PrivateArtifact = {
  revision: { ...scope, artifactId, revisionId: 'revision-a' },
  storage: 'cloudflare-r2',
  byteLength: 5,
  sha256: 'a'.repeat(64),
  contentType: 'audio/wav',
};
const signal = new AbortController().signal;

it('signs a verified R2 revision as a short-lived attachment using the real presigner', async () => {
  const client = new S3Client({
    region: 'auto',
    endpoint: 'https://fixture.r2.cloudflarestorage.com',
    forcePathStyle: true,
    credentials: { accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret' },
  });
  try {
    const signer = createR2ArtifactReadSigner(client, 'private-media');
    const findReady = jest.fn().mockResolvedValue(artifact);
    const grant = await grantPrivateArtifactRead({
      scope,
      artifactId,
      expiresInSeconds: 60,
      signal,
      index: { findReady },
      signers: new Map([[signer.provider, signer]]),
    });
    expect(findReady).toHaveBeenCalledWith(scope, artifactId, signal);
    const url = new URL(grant.url);
    expect(url.hostname).toBe('fixture.r2.cloudflarestorage.com');
    expect(url.pathname).toBe('/private-media/private/v1/studio/tenant-a/project-a/' + artifactId + '/revision-a');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    client.destroy();
  }
});

it('refuses unready and cross-project records and does not fall back across stores', async () => {
  const signRead = jest.fn();
  const findReady = jest
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...artifact, revision: { ...artifact.revision, projectId: 'project-b' } })
    .mockResolvedValueOnce({ ...artifact, storage: 'azure-blob' });
  const input = {
    scope,
    artifactId,
    expiresInSeconds: 60,
    signal,
    index: { findReady },
    signers: new Map([['cloudflare-r2' as const, { provider: 'cloudflare-r2' as const, signRead }]]),
  };
  await expect(grantPrivateArtifactRead({ ...input, expiresInSeconds: 901 })).rejects.toThrow('Invalid');
  expect(findReady).not.toHaveBeenCalled();
  await expect(grantPrivateArtifactRead(input)).rejects.toThrow('unavailable');
  await expect(grantPrivateArtifactRead(input)).rejects.toThrow('scope');
  await expect(grantPrivateArtifactRead(input)).rejects.toThrow('signing');
  expect(signRead).not.toHaveBeenCalled();
});

it('signs Azure read-only SAS parameters and rejects an expired delegation window', async () => {
  const now = Date.now();
  const key = {
    objectId: artifactId,
    tenantId: '00000000-0000-4000-8000-000000000002',
    startsAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 180_000).toISOString(),
    service: 'b' as const,
    version: '2023-11-03',
    value: btoa('a'.repeat(32)),
  };
  const getDelegationKey = jest.fn().mockResolvedValue(key);
  const signer = createAzureBlobReadSigner({ account: 'mketyfixture', container: 'private-media', getDelegationKey });
  const input = {
    scope,
    artifactId,
    expiresInSeconds: 60,
    signal,
    index: { findReady: jest.fn().mockResolvedValue({ ...artifact, storage: 'azure-blob' }) },
    signers: new Map([[signer.provider, signer]]),
  };
  const url = new URL((await grantPrivateArtifactRead(input)).url);
  expect(url.hostname).toBe('mketyfixture.blob.core.windows.net');
  expect(url.searchParams.get('sp')).toBe('r');
  expect(url.searchParams.get('sr')).toBe('b');
  expect(url.searchParams.get('spr')).toBe('https');
  expect(url.searchParams.get('rscd')).toBe('attachment');
  expect(url.searchParams.get('sig')).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  expect(url.searchParams.has('value')).toBe(false);
  getDelegationKey.mockResolvedValueOnce({ ...key, expiresAt: new Date(now + 10_000).toISOString() });
  await expect(grantPrivateArtifactRead(input)).rejects.toThrow('lifetime');
});

it('requests a managed Azure delegation key and rejects malformed responses', async () => {
  const expiry = new Date(Date.now() + 900_000).toISOString();
  const start = new Date(Date.now() - 60_000).toISOString();
  const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>()
    .mockResolvedValueOnce(new Response(
      `<UserDelegationKey><SignedOid>${artifactId}</SignedOid><SignedTid>${artifactId}</SignedTid>` +
      `<SignedStart>${start}</SignedStart><SignedExpiry>${expiry}</SignedExpiry><SignedService>b</SignedService>` +
      '<SignedVersion>2023-11-03</SignedVersion><Value>fixture</Value></UserDelegationKey>',
    ))
    .mockResolvedValueOnce(new Response('<UserDelegationKey/>'));
  const getDelegationKey = createAzureBlobDelegationKeySource({
    account: 'mketyfixture', getStorageToken: async () => 'fixture-token', fetcher,
  });
  await expect(getDelegationKey(signal)).resolves.toMatchObject({
    objectId: artifactId, expiresAt: expiry, service: 'b',
  });
  expect(fetcher).toHaveBeenCalledWith(
    'https://mketyfixture.blob.core.windows.net/?restype=service&comp=userdelegationkey',
    expect.objectContaining({
      method: 'POST', redirect: 'error',
      headers: expect.objectContaining({ Authorization: 'Bearer fixture-token' }),
      body: expect.stringMatching(/^<KeyInfo><Start>.+<\/Start><Expiry>.+<\/Expiry><\/KeyInfo>$/),
    }),
  );
  await expect(getDelegationKey(signal)).rejects.toThrow('Invalid Azure delegation key response.');
});

it('binds the R2 upload signature to an exact size, media type and create-only condition', async () => {
  const client = new S3Client({
    region: 'auto',
    endpoint: 'https://fixture.r2.cloudflarestorage.com',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret' },
  });
  try {
    const signer = createR2ArtifactUploadSigner(client, 'private-media');
    const result = await signer.signUpload(
      'private/v1/studio/tenant-a/project-a/audio-a/revision-a',
      {
        byteLength: 5,
        contentType: 'audio/wav',
        expiresInSeconds: 60,
      },
      signal,
    );
    const url = new URL(result.url);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host;if-none-match');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(result.requiredHeaders).toEqual({ 'Content-Type': 'audio/wav', 'If-None-Match': '*' });
  } finally {
    client.destroy();
  }
});
