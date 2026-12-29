import { type StaticHostingTransport, validateApplicationHostingTarget } from './hosting-contracts';
import { parseStaticSiteArtifact } from './static-site-artifact';

describe('offline hosting contracts', () => {
  it('passes the same validated file artifact to either static host', async () => {
    const artifact = parseStaticSiteArtifact({
      files: [{ path: 'index.html', content: '<h1>Preview</h1>', contentType: 'text/html; charset=utf-8' }],
    });
    for (const host of ['pages', 'swa']) {
      const deploy = jest.fn(async () => ({ id: 'offline-receipt', url: `https://${host}.example.test` }));
      const transport: StaticHostingTransport = { deploy };
      const request = { artifact, projectName: 'workspace-site', releaseRef: 'rev-a' };
      await expect(transport.deploy(request)).resolves.toHaveProperty('id', 'offline-receipt');
      expect(deploy).toHaveBeenCalledWith(request);
    }
  });

  it('requires immutable OCI and Worker inputs', () => {
    const imageDigest = `sha256:${'f'.repeat(64)}` as const;
    const bundleSha256 = 'a'.repeat(64);
    expect(() => validateApplicationHostingTarget({ runtime: 'node-oci', imageDigest, port: 3000 })).not.toThrow();
    expect(() => validateApplicationHostingTarget({ runtime: 'node-oci', imageDigest, port: 0 })).toThrow();
    expect(() =>
      validateApplicationHostingTarget({ runtime: 'node-oci', imageDigest: 'sha256:latest', port: 3000 }),
    ).toThrow();
    expect(() =>
      validateApplicationHostingTarget({
        runtime: 'cloudflare-worker',
        bundleSha256,
        compatibilityDate: '2026-12-16',
      }),
    ).not.toThrow();
    expect(() =>
      validateApplicationHostingTarget({
        runtime: 'cloudflare-worker',
        bundleSha256,
        compatibilityDate: '2026-02-30',
      }),
    ).toThrow();
  });
});
