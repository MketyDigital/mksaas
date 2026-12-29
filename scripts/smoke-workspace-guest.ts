import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBuilderRevision } from '../src/features/projects/workspaces/ai/builder-revision';
import { exportBuilderZip } from '../src/features/projects/workspaces/ai/builder-export';
import { createGuestStaticServer, restoreWorkspaceGuest, runWorkspaceGuestTask } from '../src/shared/sandbox/workspace-guest-runner';

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'mkety-workspace-guest-smoke-'));
  let passed = 0;
  async function check(name: string, work: () => Promise<void>) {
    await work();
    passed++;
    console.log('PASS ' + name);
  }
  const html = '\ufeff<!doctype html><html><body>synthetic fixture</body></html>';
  const css = 'body { color: navy; }';
  const js = 'globalThis.fixture = true;';
  try {
    const revision = await createBuilderRevision([{ path: 'index.html', content: html }, { path: 'assets/site.CSS', content: css },
      { path: 'assets/site.js', content: js }]);
    const zip = await exportBuilderZip(revision, revision.sha256);
    const archivePath = join(root, 'source.zip');
    await check('corrupted archive rejected before restore', async () => {
      const corrupted = zip.slice();
      corrupted[40] ^= 1;
      await writeFile(archivePath, corrupted);
      await assert.rejects(restoreWorkspaceGuest(root));
      await assert.rejects(readFile(join(root, 'source/index.html')));
    });
    await writeFile(archivePath, zip);
    await check('canonical restore preserves exact bytes', async () => {
      assert.equal(await restoreWorkspaceGuest(root), 3);
      assert.equal(await readFile(join(root, 'source/index.html'), 'utf8'), html);
      assert.equal(await readFile(join(root, 'source/assets/site.CSS'), 'utf8'), css);
      assert.equal(await readFile(join(root, 'source/assets/site.js'), 'utf8'), js);
    });
    await check('static build and repeat restore fence', async () => {
      await runWorkspaceGuestTask('build', root);
      assert.equal(await readFile(join(root, 'build/index.html'), 'utf8'), html);
      await assert.rejects(restoreWorkspaceGuest(root));
      await assert.rejects(runWorkspaceGuestTask('build', root));
    });
    await check('static HTTP run and real JavaScript syntax check', async () => {
      await runWorkspaceGuestTask('run', root);
      await runWorkspaceGuestTask('test', root);
    });
    await check('invalid JavaScript fails its syntax check', async () => {
      const invalidRoot = await mkdtemp(join(tmpdir(), 'mkety-workspace-guest-invalid-'));
      try {
        const invalid = await createBuilderRevision([{ path: 'index.html', content: html },
          { path: 'invalid.js', content: 'const = ;' }]);
        await writeFile(join(invalidRoot, 'source.zip'), await exportBuilderZip(invalid, invalid.sha256));
        await restoreWorkspaceGuest(invalidRoot);
        await assert.rejects(runWorkspaceGuestTask('test', invalidRoot), /did not exit successfully/);
      } finally { await rm(invalidRoot, { recursive: true, force: true }); }
    });
    await check('private loopback preview and method/path restrictions', async () => {
      const server = await createGuestStaticServer(root);
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const url = 'http://127.0.0.1:' + address.port;
        const res = await fetch(url + '/assets/site.CSS');
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-type'), 'text/css; charset=utf-8');
        assert.equal(await res.text(), css);
        assert.equal((await fetch(url + '/source.zip')).status, 404);
        assert.equal((await fetch(url + '/', { method: 'POST' })).status, 404);
        assert.equal((await fetch(url + '/', { method: 'HEAD' })).status, 200);
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
    console.log('Passed ' + passed + ' offline guest checks; synthetic static source only.');
  } finally { await rm(root, { recursive: true, force: true }); }
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
