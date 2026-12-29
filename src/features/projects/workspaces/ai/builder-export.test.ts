/** @jest-environment node */
import { createBuilderRevision } from './builder-revision';
import { exportBuilderZip, verifyBuilderRevision } from './builder-export';
import { readWorkspaceZip } from '@/features/projects/server/workspace-zip';

describe('verified builder export', () => {
  const files = [
    { path: 'index.html', content: '<h1>Olá 🌍</h1>\n' },
    { path: 'assets/app.css', content: 'body { color: red; }\n' },
    { path: 'empty.js', content: '' },
  ];
  it('produces byte-identical ZIP archives and round-trips exact UTF-8 source', async () => {
    const a = await createBuilderRevision(files);
    const b = await createBuilderRevision([...files].reverse());
    const zip = await exportBuilderZip(a, a.sha256);
    expect(zip).toEqual(await exportBuilderZip(b, b.sha256));
    const entries = await readWorkspaceZip(zip.buffer, new AbortController().signal);
    expect([...entries.keys()]).toEqual(['assets/app.css', 'empty.js', 'index.html']);
    for (const file of files) {
      expect(new TextDecoder().decode(entries.get(file.path))).toBe(file.content);
    }
  });
  it('rejects stale, tampered and unsupported manifests before export', async () => {
    const revision = await createBuilderRevision(files);
    await expect(exportBuilderZip(revision, '0'.repeat(64))).rejects.toThrow('integrity');
    await expect(exportBuilderZip({ ...revision, files: [{ path: 'index.html', content: 'tampered' }] }, revision.sha256)).rejects.toThrow('integrity');
    await expect(verifyBuilderRevision({ ...revision, version: 2 as 1 }, revision.sha256)).rejects.toThrow('integrity');
    await expect(exportBuilderZip({ ...revision, files: [...files, { path: '../escape.js', content: 'x' }] }, revision.sha256)).rejects.toThrow('Invalid builder file');
  });
});
