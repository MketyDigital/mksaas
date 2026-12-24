/** @jest-environment node */

import { createWorkspacePreviewHost, type WorkspacePreviewHostDependencies } from './workspace-preview-host';
import { WORKSPACE_PREVIEW_EXCHANGE_PATH } from './workspace-preview-origin';
import type { WorkspacePreviewLease } from './workspace-preview-gateway';

const sessionId = '00000000-0000-4000-8000-000000000001';
const scope = { product: 'ai-workspace' as const, tenantId: 'tenant', projectId: 'project', userId: 'user' };
const platformOrigin = 'https://app.example.com';
const previewDomain = 'preview.example.net';
const base = 'https://' + sessionId + '.' + previewDomain;
const code = 'a'.repeat(43);
const credential = 'b'.repeat(43);

function setup() {
  const lease: WorkspacePreviewLease = { sessionId, scope, provider: 'fixture', providerVersion: 'v1',
    port: 3000, expiresAt: 61_000, state: 'active' };
  const dependencies: jest.Mocked<WorkspacePreviewHostDependencies> = {
    exchange: jest.fn().mockResolvedValueOnce({ credential, scope, expiresAt: lease.expiresAt }).mockResolvedValue(null),
    authenticateCredential: jest.fn().mockResolvedValue(scope),
    findLease: jest.fn().mockResolvedValue(lease),
    assertCanPreview: jest.fn().mockResolvedValue(undefined),
    read: jest.fn().mockImplementation(async () => new Response('fixture', { headers: { 'content-type': 'text/plain' } })),
  };
  const host = createWorkspacePreviewHost({ platformOrigin, previewDomain, dependencies, now: () => 1_000 });
  return { host, dependencies, lease };
}
function exchange(origin = platformOrigin, body = 'code=' + code) {
  return new Request(base + WORKSPACE_PREVIEW_EXCHANGE_PATH, {
    method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body,
  });
}
describe('preview host login exchange', () => {
  it('sets only a host-bound secure cookie and redirects without the code', async () => {
    const { host, dependencies } = setup();
    const receipt = await host(exchange());
    expect(receipt.status).toBe(303);
    expect(receipt.headers.get('location')).toBe('/');
    expect(receipt.headers.get('set-cookie')).toBe('__Host-mkety-preview=' + credential +
      '; Max-Age=60; Path=/; Secure; HttpOnly; SameSite=Lax');
    expect(dependencies.exchange).toHaveBeenCalledWith(sessionId, code, expect.any(AbortSignal));
    expect((await host(exchange())).status).toBe(404);
    expect((await host(new Request(base + '/', {
      headers: { cookie: '__Host-mkety-preview=' + credential, 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' },
    }))).status).toBe(200);
    expect(dependencies.authenticateCredential).toHaveBeenCalledTimes(2);
  });

  it('rejects untrusted exchange origins, malformed bodies and guest access to the exchange path', async () => {
    const { host, dependencies } = setup();
    expect((await host(exchange('https://attacker.example.org'))).status).toBe(404);
    expect((await host(exchange(platformOrigin, 'code=' + code + '&code=' + code))).status).toBe(404);
    expect((await host(exchange(platformOrigin, 'a'.repeat(129)))).status).toBe(404);
    expect((await host(new Request(base + WORKSPACE_PREVIEW_EXCHANGE_PATH))).status).toBe(404);
    expect(dependencies.exchange).not.toHaveBeenCalled();
    expect(dependencies.read).not.toHaveBeenCalled();
  });

  it('refuses duplicate cookies, query tokens, expired and revoked credentials', async () => {
    const { host, dependencies } = setup();
    expect((await host(new Request(base + '/?token=' + credential))).status).toBe(404);
    expect((await host(new Request(base + '/', { headers: {
      cookie: '__Host-mkety-preview=' + credential + '; __Host-mkety-preview=' + code,
    } }))).status).toBe(404);
    expect(dependencies.authenticateCredential).not.toHaveBeenCalled();
    dependencies.authenticateCredential.mockResolvedValueOnce(scope).mockResolvedValueOnce(null);
    expect((await host(new Request(base + '/', { headers: { cookie: '__Host-mkety-preview=' + credential } }))).status).toBe(404);
  });

  it('rejects a sibling preview domain under the platform registrable domain', () => {
    const { dependencies } = setup();
    expect(() => createWorkspacePreviewHost({ platformOrigin, previewDomain: 'preview.example.com', dependencies })).toThrow('isolated');
  });
});
