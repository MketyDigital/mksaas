/** @jest-environment node */
import { applyBuilderPatch, createBuilderRevision } from './builder-revision';

const html = { path: 'index.html', content: '<h1>Draft</h1>' };
const css = { path: 'assets/app.css', content: 'body { color: red; }' };

describe('builder revisions', () => {
  it('canonicalizes order and preserves exact source', async () => {
    const a = await createBuilderRevision([html, css]);
    const b = await createBuilderRevision([css, html]);
    expect(a.sha256).toEqual(b.sha256);
    expect(a.files).toEqual([css, html]);
    expect(Object.isFrozen(a.files)).toBe(true);
  });
  it('applies exact patches without mutating the original', async () => {
    const base = await createBuilderRevision([html, css]);
    const next = await applyBuilderPatch(base, base.sha256, [
      { path: css.path, before: css.content, after: null },
      { path: 'app.js', before: null, after: 'console.log(1);' },
    ]);
    expect(next.sha256).not.toEqual(base.sha256);
    expect(next.files.map(({ path }) => path)).toEqual(['app.js', 'index.html']);
    expect(base.files).toHaveLength(2);
    await expect(applyBuilderPatch(base, next.sha256, [{ path: css.path, before: css.content, after: null }])).rejects.toThrow('Stale');
    await expect(applyBuilderPatch(base, base.sha256, [{ path: css.path, before: 'wrong', after: null }])).rejects.toThrow('conflict');
    await expect(applyBuilderPatch(base, base.sha256, [{ path: html.path, before: html.content, after: null }])).rejects.toThrow('Entry');
  });
  it.each(['../app.js', '/app.js', 'assets//app.js', 'assets/../app.js', 'CON.js', '_headers', 'app.php', 'INDEX.HTML'])('rejects unsafe or colliding path %s', async (path) => {
    await expect(createBuilderRevision([html, { path, content: 'x' }])).rejects.toThrow();
  });
  it('rejects oversize and file-directory conflicts', async () => {
    await expect(createBuilderRevision([html, { path: 'large.js', content: 'x'.repeat(256001) }])).rejects.toThrow('size');
    await expect(createBuilderRevision([html, { path: 'app.js', content: 'x' }, { path: 'app.js/a.css', content: 'x' }])).rejects.toThrow('Conflicting');
  });
});
