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
