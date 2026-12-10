import { createStaticAppArtifact, parseStaticAppProposal } from './static-app-artifact';

describe('AI Studio static app artifact', () => {
  it('accepts a bounded proposal and creates a static Pages artifact with safe response headers', () => {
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
    expect(createStaticAppArtifact(proposal!)).toEqual({
      files: [
        {
          path: 'index.html',
          content: '<!doctype html><h1>Help</h1>',
          contentType: 'text/html; charset=utf-8',
        },
        {
          path: '_headers',
          content: expect.stringContaining("connect-src 'none'"),
          contentType: 'text/plain; charset=utf-8',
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
