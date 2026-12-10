import { parseStaticSiteArtifact } from './static-site-artifact';

const valid = { files: [{ path: 'index.html', content: '<h1>Hello</h1>', contentType: 'text/html; charset=utf-8' }] };

describe('parseStaticSiteArtifact', () => {
  it('accepts bounded static HTML files', () => expect(parseStaticSiteArtifact(valid)).toEqual(valid));
  it('requires index.html', () =>
    expect(() => parseStaticSiteArtifact({ files: [{ ...valid.files[0], path: 'home.html' }] })).toThrow(/index.html/));
  it('rejects traversal, duplicate paths, unsupported types, and oversized artifacts', () => {
    expect(() => parseStaticSiteArtifact({ files: [{ ...valid.files[0], path: '../index.html' }] })).toThrow(/unsafe/i);
    expect(() => parseStaticSiteArtifact({ files: [valid.files[0], valid.files[0]] })).toThrow(/duplicate/i);
    expect(() =>
      parseStaticSiteArtifact({ files: [{ ...valid.files[0], contentType: 'application/javascript' }] }),
    ).toThrow(/unsupported/i);
    expect(() => parseStaticSiteArtifact({ files: [{ ...valid.files[0], content: 'x'.repeat(1_000_001) }] })).toThrow(
      /1 MiB/i,
    );
  });
});
