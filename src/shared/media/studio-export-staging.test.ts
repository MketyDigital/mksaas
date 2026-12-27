/** @jest-environment node */
import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { stageStudioExportFile } from './studio-export-staging';
import { STUDIO_V2_BLOCK_BYTES } from '../infrastructure/studio-large-media-plan';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function withFile(bytes: Buffer, run: (path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-export-test-'));
  const path = join(dir, 'output.mp4');
  try {
    await writeFile(path, bytes);
    await run(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it('stages blocks sequentially and returns the exact manifest at the inclusive limit', async () => {
  const first = Buffer.alloc(STUDIO_V2_BLOCK_BYTES, 1);
  const last = Buffer.from([2, 3, 4]);
  const bytes = Buffer.concat([first, last]);
  const hashes = [digest(first), digest(last)];
  const seen: number[] = [];
  await withFile(bytes, async (path) => {
    const result = await stageStudioExportFile({
      path, maxBytes: bytes.length, signal: new AbortController().signal,
      authorize: async () => {},
      stageBlock: async (block) => {
        expect(block.index).toBe(seen.length);
        expect(block.sha256).toBe(digest(block.bytes));
        expect(block.sha256).toBe(hashes[block.index]);
        seen.push(block.bytes.length);
      },
    });
    expect(seen).toEqual([first.length, last.length]);
    expect(result).toEqual({ version: 2, contentType: 'video/mp4', byteLength: bytes.length, sha256: digest(bytes), chunkSha256: hashes });
  });
});

it('does not stage an output larger than its reservation', async () => {
  const stageBlock = jest.fn(async () => {});
  await withFile(Buffer.alloc(17), async (path) => {
    await expect(stageStudioExportFile({ path, maxBytes: 16, signal: new AbortController().signal,
      authorize: async () => {}, stageBlock })).rejects.toThrow('reservation');
  });
  expect(stageBlock).not.toHaveBeenCalled();
});

it.each(['revoked', 'cancelled'] as const)('withholds proof and stops staging when %s after the first block', async (mode) => {
  const controller = new AbortController();
  let staged = 0;
  const bytes = Buffer.alloc(STUDIO_V2_BLOCK_BYTES + 1);
  await withFile(bytes, async (path) => {
    await expect(stageStudioExportFile({
      path, maxBytes: bytes.length, signal: controller.signal,
      authorize: async () => { if (staged && mode === 'revoked') throw new Error('revoked'); },
      stageBlock: async () => {
        staged++;
        if (mode === 'cancelled') controller.abort(new Error('cancelled'));
      },
    })).rejects.toThrow(mode);
  });
  expect(staged).toBe(1);
});

it('fails closed if the scratch file changes during the attempt', async () => {
  await withFile(Buffer.from([1, 2]), async (path) => {
    await expect(stageStudioExportFile({
      path, maxBytes: 4, signal: new AbortController().signal,
      authorize: async () => {},
      stageBlock: async () => appendFile(path, Buffer.from([3])),
    })).rejects.toThrow('changed while staging');
  });
});
