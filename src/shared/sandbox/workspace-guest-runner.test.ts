/** @jest-environment node */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '@/features/projects/workspaces/ai/builder-export';
import { createGuestStaticServer, restoreWorkspaceGuest, runWorkspaceGuestTask } from './workspace-guest-runner';

describe('fixed workspace guest runner', () => {
  let root: string;
  const html = '\ufeff<!doctype html><html><body>fixture</body></html>';
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'mkety-guest-test-'));
    const revision = await createBuilderRevision([{ path: 'index.html', content: html },
      { path: 'assets/site.CSS', content: 'body { color: navy; }' }]);
    await writeFile(join(root, 'source.zip'), await exportBuilderZip(revision, revision.sha256));
  });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it('restores exact bytes, handles uppercase extensions, builds only into a fresh directory and rejects a second restore', async () => {
    expect(await restoreWorkspaceGuest(root)).toBe(2);
    expect(await readFile(join(root, 'source/index.html'), 'utf8')).toBe(html);
    await runWorkspaceGuestTask('build', root);
    expect(await readFile(join(root, 'build/index.html'), 'utf8')).toBe(html);
    await expect(restoreWorkspaceGuest(root)).rejects.toThrow();
    await expect(runWorkspaceGuestTask('build', root)).rejects.toThrow();
  });

  it('serves only restored manifest files on loopback and rejects writes', async () => {
    await restoreWorkspaceGuest(root);
    const server = await createGuestStaticServer(root);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Fixture listener unavailable.');
      const base = 'http://127.0.0.1:' + address.port;
      const result = await fetch(base + '/assets/site.CSS');
      expect(result.status).toBe(200);
      expect(result.headers.get('content-type')).toBe('text/css; charset=utf-8');
      expect(await result.text()).toBe('body { color: navy; }');
      expect((await fetch(base + '/source.zip')).status).toBe(404);
      expect((await fetch(base + '/', { method: 'POST' })).status).toBe(404);
      expect((await fetch(base + '/', { method: 'HEAD' })).status).toBe(200);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects changed archive bytes before restoring any files', async () => {
    const archive = await readFile(join(root, 'source.zip'));
    archive[40] ^= 1;
    await writeFile(join(root, 'source.zip'), archive);
    await expect(restoreWorkspaceGuest(root)).rejects.toThrow();
    await expect(readFile(join(root, 'source/index.html'))).rejects.toThrow();
  });
});
