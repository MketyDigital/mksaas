import { createStaticAppArtifact, parseStaticAppProposal } from './static-app-artifact';

describe('AI Studio static app artifact', () => {
  it('accepts a bounded proposal and creates a deterministic single-module Worker bundle', () => {
    const proposal = parseStaticAppProposal({
      name: ' Help Desk ',
      description: ' A tiny help page. ',
      html: '<!doctype html><h1>Help</h1>',
    });

    expect(proposal).toEqual({
      name: 'Help Desk',
      description: 'A tiny help page.',
      html: '<!doctype html><h1>Help</h1>',
    });
    expect(createStaticAppArtifact(proposal!, '2026-12-10')).toEqual({
      mainModule: 'index.js',
      compatibilityDate: '2026-12-10',
      modules: [
        {
          name: 'index.js',
          source: expect.stringContaining("connect-src 'none'"),
          contentType: 'application/javascript+module',
        },
      ],
    });
  });

  it.each([
    null,
    [],
    { name: '', description: '', html: '<h1>Draft</h1>' },
    { name: 'x'.repeat(81), description: '', html: '<h1>Draft</h1>' },
    { name: 'Draft', description: '', html: 'x'.repeat(48_001) },
  ])('rejects invalid or oversized app proposals', (value) => {
    expect(parseStaticAppProposal(value)).toBeNull();
  });
});
