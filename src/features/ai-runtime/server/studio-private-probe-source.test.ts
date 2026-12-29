/** @jest-environment node */
import { createHash, randomUUID } from 'node:crypto';

import type { Database } from '@/shared/db';
import type { PrivateArtifact } from '@/shared/infrastructure/private-artifacts';

import { createStudioPrivateProbeSource } from './studio-private-probe-source';

const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function fixture() {
  const ftyp = Buffer.from('000000106674797069736f6d00000000', 'hex');
  const moov = Buffer.from('000000106d6f6f760000000866726565', 'hex');
  const bytes = Buffer.concat([ftyp, moov, Buffer.from('000000096d64617400', 'hex')]);
  const sha256 = hash(bytes);
  const manifest = { version: 2, contentType: 'video/mp4', byteLength: bytes.length, sha256, chunkSha256: [sha256] };
  const session = { manifest, manifestSha256: hash(JSON.stringify(manifest)), byteLength: bytes.length };
  const artifact = {
    revision: { product: 'studio', artifactId: randomUUID(), revisionId: randomUUID(), tenantId: randomUUID(), projectId: randomUUID() },
    storage: 'azure-blob', contentType: 'video/mp4', byteLength: bytes.length, sha256,
  } as const satisfies PrivateArtifact;
  const limit = jest.fn().mockResolvedValue([session]);
  const database = { select: () => ({ from: () => ({ where: () => ({ limit }) }) }) } as unknown as Database;
  const authorizeCurrentLeaseAndSource = jest.fn<Promise<void>, [AbortSignal]>().mockResolvedValue(undefined);
  const fetcher = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>().mockImplementation(async () => new Response(Uint8Array.from(bytes), {
    status: 206, headers: { 'content-length': String(bytes.length), 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}` },
  }));
  const getStorageToken = jest.fn().mockResolvedValue('fixture');
  const read = createStudioPrivateProbeSource({ database, account: 'fixture', container: 'media', getStorageToken, fetcher });
  return { read, ftyp, moov, fetcher, getStorageToken, limit, session, input: { artifact, contractId: randomUUID(),
    authorizeCurrentLeaseAndSource, signal: new AbortController().signal } };
}

it('returns metadata from the scoped verified block and checks authorization around the read', async () => {
  const { read, ftyp, moov, input, fetcher } = fixture();
  await expect(read(input)).resolves.toEqual({ ftyp: Uint8Array.from(ftyp), moov: Uint8Array.from(moov) });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(input.authorizeCurrentLeaseAndSource).toHaveBeenCalledTimes(4);
  const calls = input.authorizeCurrentLeaseAndSource.mock.invocationCallOrder;
  expect(calls[1]).toBeLessThan(fetcher.mock.invocationCallOrder[0]!);
  expect(calls[2]).toBeGreaterThan(fetcher.mock.invocationCallOrder[0]!);
});

it('withholds metadata when the lease or source is revoked during storage access', async () => {
  const { read, input, fetcher } = fixture();
  input.authorizeCurrentLeaseAndSource.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error('revoked'));
  await expect(read(input)).rejects.toThrow('revoked');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['manifest change', 'ambiguous promotion'])('does not touch storage for %s', async kind => {
  const { read, input, limit, session, getStorageToken } = fixture();
  limit.mockResolvedValue(kind === 'manifest change' ? [{ ...session, manifestSha256: '0'.repeat(64) }] : [session, session]);
  await expect(read(input)).rejects.toThrow('Studio private probe source unavailable');
  expect(getStorageToken).not.toHaveBeenCalled();
});
