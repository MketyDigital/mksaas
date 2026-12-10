import { CloudflarePagesApiTransport } from './cloudflare-pages';

const accountId = 'a'.repeat(32);
const artifact = {
  files: [{ path: 'index.html', content: '<h1>Hello</h1>', contentType: 'text/html; charset=utf-8' }],
};
const ok = (result: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ success: status >= 200 && status < 300, result }),
  }) as Response;

describe('Cloudflare Pages API transport', () => {
  it('creates a Pages project, uploads missing assets, and deploys the production manifest', async () => {
    const fetcher = jest
      .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(ok({}, 404))
      .mockResolvedValueOnce(ok({ name: 'mkety-acme-site', production_branch: 'main' }))
      .mockResolvedValueOnce(ok({ jwt: 'upload-jwt' }))
      .mockResolvedValueOnce(ok(['4b214a5d71afee6f818a599f43db3e56']))
      .mockResolvedValueOnce(ok({ id: 'upload' }))
      .mockResolvedValueOnce(ok({ id: 'deploy-1', url: 'https://mkety-acme-site.pages.dev/' }))
      .mockResolvedValueOnce(ok({ latest_stage: { name: 'deploy', status: 'success' } }));
    const api = new CloudflarePagesApiTransport({ accountId, apiToken: 'opaque', fetcher });
    await expect(
      api.deploy({ projectName: 'mkety-acme-site', artifact, releaseRef: 'ai-studio-static' }),
    ).resolves.toEqual({
      id: 'deploy-1',
      url: 'https://mkety-acme-site.pages.dev/',
    });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/mkety-acme-site`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/mkety-acme-site/upload-token`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/assets/check-missing`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/assets/upload`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/mkety-acme-site/deployments`,
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/pages/projects/mkety-acme-site/deployments/deploy-1`,
    ]);
    expect(new Headers(fetcher.mock.calls[3]?.[1]?.headers).get('Authorization')).toBe('Bearer upload-jwt');
    expect(JSON.parse(String(fetcher.mock.calls[4]?.[1]?.body))).toEqual([
      {
        key: '4b214a5d71afee6f818a599f43db3e56',
        value: 'PGgxPkhlbGxvPC9oMT4=',
        metadata: { contentType: 'text/html; charset=utf-8' },
        base64: true,
      },
    ]);
    expect(new Headers(fetcher.mock.calls[4]?.[1]?.headers).get('Authorization')).toBe('Bearer upload-jwt');
    const deploymentForm = fetcher.mock.calls[5]?.[1]?.body as FormData;
    expect(deploymentForm.get('branch')).toBe('main');
    expect(deploymentForm.get('manifest')).toContain('index.html');
    expect(deploymentForm.get('commit_message')).toBe('ai-studio-static');
  });

  it('fails closed on provider errors and unexpected deployment URLs', async () => {
    const failing = new CloudflarePagesApiTransport({
      accountId,
      apiToken: 'opaque',
      fetcher: async () => ok({}, 403),
    });
    await expect(failing.deploy({ projectName: 'mkety-acme-site', artifact, releaseRef: 'r1' })).rejects.toThrow(
      /Cloudflare Pages deployment failed \(HTTP 403\)/,
    );
    const responses = [
      ok({ name: 'mkety-acme-site', production_branch: 'main' }),
      ok({ jwt: 'upload-jwt' }),
      ok([]),
      ok({ id: 'deploy-1', url: 'https://elsewhere.example' }),
    ];
    const wrongUrl = new CloudflarePagesApiTransport({
      accountId,
      apiToken: 'opaque',
      fetcher: async () => responses.shift()!,
    });
    await expect(wrongUrl.deploy({ projectName: 'mkety-acme-site', artifact, releaseRef: 'r1' })).rejects.toThrow(
      /valid deployment URL/,
    );
  });
});
