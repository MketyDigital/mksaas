import { buildSafeBuilderPreview } from './builder-preview';
import { createBuilderRevision } from './builder-revision';

it('renders saved layout and CSS without active source elements or external links', async () => {
  const revision = await createBuilderRevision([
    { path: 'index.html', content: '<h1 class="hero" onclick="alert(1)">Hello</h1><script>alert(1)</script><a href="https://example.org">Link</a><iframe src="https://example.org"></iframe>' },
    { path: 'app.css', content: '.hero { color: red; }' },
  ]);
  const preview = await buildSafeBuilderPreview(revision, revision.sha256);
  expect(preview).toContain('<h1 class="hero">Hello</h1>');
  expect(preview).toContain('.hero { color: red; }');
  expect(preview).not.toMatch(/onclick|<script|<iframe|href=/);
  expect(preview).toContain("default-src 'none'");
});

it('rejects excessively nested markup', async () => {
  const revision = await createBuilderRevision([{ path: 'index.html', content: '<div>'.repeat(140) + 'deep' + '</div>'.repeat(140) }]);
  await expect(buildSafeBuilderPreview(revision, revision.sha256)).rejects.toThrow('complexity');
});

it('previews a verified secondary page with native controls and no submissions', async () => {
  const revision = await createBuilderRevision([
    { path: 'index.html', content: 'Home' },
    { path: 'about/team.html', content: '<details open><summary>Team</summary><form action="/post"><label for="x">Show</label><input id="x" type="checkbox" checked onchange="bad()"><input type="radio" name="group"><input type="password"><input type="file"></form></details>' },
    { path: 'data.json', content: '{}' },
  ]);
  const render = (path: string) => buildSafeBuilderPreview(revision, revision.sha256, path);
  const html = await render('about/team.html');
  expect(html).toContain('<details open=""><summary>Team</summary>');
  expect(html).toContain('<label for="x">Show</label>');
  expect(html).toContain('type="checkbox" checked=""');
  expect(html).toContain('type="radio" name="group"');
  expect(html).not.toMatch(/Home|<form|onchange|password|type="file"/);
  await expect(render('missing.html')).rejects.toThrow('HTML page');
  await expect(render('data.json')).rejects.toThrow('HTML page');
  await expect(buildSafeBuilderPreview(revision, '0'.repeat(64), 'about/team.html')).rejects.toThrow('integrity');
});
