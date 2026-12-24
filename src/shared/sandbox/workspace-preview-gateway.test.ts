/** @jest-environment node */

import { createWorkspacePreviewGateway, type WorkspacePreviewGatewayDependencies, type WorkspacePreviewLease } from './workspace-preview-gateway';

const sessionId = '00000000-0000-4000-8000-000000000001';
const scope = { product: 'ai-workspace' as const, tenantId: 'tenant-a', projectId: 'project-a', userId: 'user-a' };
const previewDomain = 'preview.example.net';
const platformOrigin = 'https://app.example.com';
const url = 'https://' + sessionId + '.' + previewDomain;

function setup() {
  const lease: WorkspacePreviewLease = {
    sessionId, scope, provider: 'fixture', providerVersion: 'v1', port: 3000, expiresAt: 2_000, state: 'active',
  };
  const dependencies: jest.Mocked<WorkspacePreviewGatewayDependencies> = {
    authenticate: jest.fn().mockResolvedValue(scope),
    findLease: jest.fn().mockResolvedValue(lease),
    assertCanPreview: jest.fn().mockResolvedValue(undefined),
    read: jest.fn().mockImplementation(async () => new Response('<h1>Fixture</h1>', {
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'attacker=1',
        'Access-Control-Allow-Origin': '*', Location: 'https://elsewhere.test' },
    })),
  };
  const gateway = createWorkspacePreviewGateway({ previewDomain, platformOrigin, dependencies, now: () => 1_000 });
  return { gateway, dependencies, lease };
}

describe('isolated execution preview gateway boundary', () => {
  it('uses an exact per-session host and fresh authorization and strips untrusted headers', async () => {
    const { gateway, dependencies, lease } = setup();
    const response = await gateway(new Request(url + '/index.html', { headers: { Cookie: 'preview-session=fixture' } }));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('<h1>Fixture</h1>');
    expect(dependencies.read).toHaveBeenCalledWith(lease, '/index.html', 'GET', expect.any(AbortSignal));
    expect(dependencies.assertCanPreview).toHaveBeenCalledTimes(2);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('content-security-policy')).toContain('frame-ancestors ' + platformOrigin);
    expect(response.headers.get('content-security-policy')).toContain("worker-src 'none'");
  });

  it.each(['https://app.example.com/index.html', url + '/?token=secret', url + '/%2fprivate', url + '/%5cprivate',
    'https://' + sessionId + '.evil.' + previewDomain + '/index.html'])('rejects untrusted URL %s', async (target) => {
    const { gateway, dependencies } = setup();
    expect((await gateway(new Request(target))).status).toBe(404);
    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it('denies a cross-owner, expired, revoked or unauthenticated lease', async () => {
    const { gateway, dependencies, lease } = setup();
    dependencies.findLease.mockResolvedValueOnce({ ...lease, scope: { ...scope, userId: 'other' } });
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.findLease.mockResolvedValueOnce({ ...lease, expiresAt: 1_000 });
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.findLease.mockResolvedValueOnce({ ...lease, state: 'revoked' });
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.authenticate.mockResolvedValueOnce(null);
    expect((await gateway(new Request(url))).status).toBe(404);
    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it('discards content if access or the lease changes during the provider read', async () => {
    const { gateway, dependencies, lease } = setup();
    dependencies.findLease.mockResolvedValueOnce(lease).mockResolvedValueOnce({ ...lease, state: 'revoked' });
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.assertCanPreview.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
    expect((await gateway(new Request(url))).status).toBe(404);
  });

  it('rejects writes, upgrade, redirect and oversized content', async () => {
    const { gateway, dependencies } = setup();
    expect((await gateway(new Request(url, { method: 'POST' }))).status).toBe(404);
    expect((await gateway(new Request(url, { headers: { upgrade: 'websocket' } }))).status).toBe(404);
    expect((await gateway(new Request(url, { headers: { 'service-worker': 'script' } }))).status).toBe(404);
    dependencies.read.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'https://example.com' } }));
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.read.mockResolvedValueOnce(new Response('oversized', {
      headers: { 'content-type': 'text/html', 'content-length': '8000001' },
    }));
    expect((await gateway(new Request(url))).status).toBe(404);
    dependencies.read.mockResolvedValueOnce(new Response(new Uint8Array(8_000_001), { headers: { 'content-type': 'text/plain' } }));
    expect((await gateway(new Request(url))).status).toBe(404);
  });
});
