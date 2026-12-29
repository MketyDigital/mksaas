/** @jest-environment node */
import { parseStaticSiteArtifact } from '@/features/deploy/server/providers/static-site-artifact';
import { createBuilderRevision } from './builder-revision';
import { createBuilderStaticArtifact } from './builder-static-artifact';

it('converts verified static files and adds platform-owned headers', async () => {
  const revision = await createBuilderRevision([
    { path: 'index.html', content: '<link rel="stylesheet" href="app.css"><script src="app.js"></script>' },
    { path: 'app.css', content: 'body { color: red; }' },
    { path: 'app.js', content: '' },
  ]);
  const artifact = parseStaticSiteArtifact(await createBuilderStaticArtifact(revision, revision.sha256));
  expect(artifact.files.find((file) => file.path === 'app.css')?.contentType).toBe('text/css; charset=utf-8');
  expect(artifact.files.find((file) => file.path === 'app.js')?.contentType).toBe('application/javascript; charset=utf-8');
  expect(artifact.files.find((file) => file.path === '_headers')?.content).toContain("connect-src 'none'");
  await expect(createBuilderStaticArtifact(revision, '0'.repeat(64))).rejects.toThrow('integrity');
  const ts = await createBuilderRevision([...revision.files, { path: 'main.ts', content: 'let x = 1;' }]);
  await expect(createBuilderStaticArtifact(ts, ts.sha256)).rejects.toThrow('unsupported');
});
