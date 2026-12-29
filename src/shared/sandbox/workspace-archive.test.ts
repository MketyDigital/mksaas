/** @jest-environment node */

import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';

import { DEFAULT_SANDBOX_LIMITS } from './contracts';
import { assertWorkspaceSourceArchive, parseWorkspaceSourceArchive } from './workspace-archive';

async function archive() {
  const revision = await createBuilderRevision([
    { path: 'index.html', content: '<!doctype html><html><body>safe</body></html>' },
    { path: 'assets/site.css', content: 'body { color: navy; }' },
  ]);
  return exportBuilderZip(revision, revision.sha256);
}

describe('canonical workspace source archive', () => {
  it('accepts the exact stored ZIP produced from a verified builder revision', async () => {
    const bytes = await archive();
    expect(() => assertWorkspaceSourceArchive(bytes, DEFAULT_SANDBOX_LIMITS)).not.toThrow();
  });

  it('preserves a UTF-8 BOM in file contents without changing restored bytes', async () => {
    const content = '\ufeff<!doctype html><html><body>safe</body></html>';
    const revision = await createBuilderRevision([{ path: 'index.html', content }]);
    const bytes = await exportBuilderZip(revision, revision.sha256);
    expect(parseWorkspaceSourceArchive(bytes, DEFAULT_SANDBOX_LIMITS)).toEqual([{ path: 'index.html', content }]);
  });

  it('rejects malformed data and payload checksum changes', async () => {
    const bytes = await archive();
    expect(() => assertWorkspaceSourceArchive(bytes.subarray(0, bytes.byteLength - 1), DEFAULT_SANDBOX_LIMITS)).toThrow();
    const corrupted = bytes.slice();
    const payloadOffset = 30 + 'assets/site.css'.length;
    corrupted[payloadOffset] = (corrupted[payloadOffset] ?? 0) ^ 1;
    expect(() => assertWorkspaceSourceArchive(corrupted, DEFAULT_SANDBOX_LIMITS)).toThrow();
  });

  it('rejects traversal paths and deflated archive entries', async () => {
    const bytes = await archive();
    const traversal = bytes.slice();
    const view = new DataView(traversal.buffer, traversal.byteOffset, traversal.byteLength);
    const end = traversal.byteLength - 22;
    const centralOffset = view.getUint32(end + 16, true);
    const invalidName = new TextEncoder().encode('../index.h');
    traversal.set(invalidName, 30);
    traversal.set(invalidName, centralOffset + 46);
    expect(() => assertWorkspaceSourceArchive(traversal, DEFAULT_SANDBOX_LIMITS)).toThrow();

    const compressed = bytes.slice();
    const compressedView = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
    const compressedCentralOffset = compressedView.getUint32(end + 16, true);
    compressedView.setUint16(8, 8, true);
    compressedView.setUint16(compressedCentralOffset + 10, 8, true);
    expect(() => assertWorkspaceSourceArchive(compressed, DEFAULT_SANDBOX_LIMITS)).toThrow();
  });

  it('enforces the configured extracted byte ceiling', async () => {
    const bytes = await archive();
    expect(() =>
      assertWorkspaceSourceArchive(bytes, { ...DEFAULT_SANDBOX_LIMITS, maxExtractedBytes: 1 }),
    ).toThrow();
  });
});
