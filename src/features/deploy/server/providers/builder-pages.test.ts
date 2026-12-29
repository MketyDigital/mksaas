/** @jest-environment node */
import { createBuilderRevision } from '@/features/projects/workspaces/ai/builder-revision';
import { createBuilderStaticArtifact } from '@/features/projects/workspaces/ai/builder-static-artifact';

import { CloudflarePagesApiTransport } from './cloudflare-pages';
import { builderResponseHeaders, parseStaticSiteArtifact } from './static-site-artifact';

it('sends platform headers separately and preserves MIME identity through Pages uploads', async () => {
  const revision = await createBuilderRevision(['index.html', 'a.css', 'b.css', 'app.js'].map(
    (path) => ({ path, content: '<h1>Hello</h1>' }),
  ));
  const artifact = parseStaticSiteArtifact(await createBuilderStaticArtifact(revision, revision.sha256));
  // Wrangler 4.129.0 hashFile vectors for identical bytes with distinct extensions.
  const css = '3ee675db124733627b60d6790e3d24ed';
  const js = '7b6a02115ba1807f168b56eec72b91c7';
  const html = '8deb79e268ae1932009657bb3e496c87';
  const replies = [
    { name: 'demo', production_branch: 'main' }, { jwt: 'upload' }, [css, js], {},
    { id: 'one', url: 'https://demo.pages.dev/' }, { latest_stage: { name: 'deploy', status: 'success' } },
  ];
  const requests: RequestInit[] = [];
  const api = new CloudflarePagesApiTransport({
    accountId: 'a'.repeat(32), apiToken: 'fixture',
    fetcher: async (_url, init) => {
      requests.push(init ?? {});
      return Response.json({ success: true, result: replies.shift() });
    },
  });
  await api.deploy({ projectName: 'demo', artifact, releaseRef: 'builder:' + revision.sha256 });
  expect(JSON.parse(String(requests[2]!.body))).toEqual({ hashes: [css, js, html] });
  expect(JSON.parse(String(requests[3]!.body))).toEqual([
    expect.objectContaining({ key: css, metadata: { contentType: 'text/css; charset=utf-8' } }),
    expect.objectContaining({ key: js, metadata: { contentType: 'application/javascript; charset=utf-8' } }),
  ]);
  const form = requests[4]!.body as FormData;
  expect(JSON.parse(String(form.get('manifest')))).toEqual({
    '/index.html': html, '/a.css': css, '/b.css': css, '/app.js': js,
  });
  expect(await (form.get('_headers') as Blob).text()).toBe(builderResponseHeaders);
  expect(builderResponseHeaders).toContain('X-Content-Type-Options: nosniff');
  const changed = artifact.files.map((file) => file.path === '_headers' ? { ...file, content: 'custom' } : file);
  await expect(api.deploy({ projectName: 'demo', artifact: { files: changed }, releaseRef: 'test' }))
    .rejects.toThrow('Unsupported Pages response headers');
  expect(requests).toHaveLength(6);
});
