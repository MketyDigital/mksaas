import assert from 'node:assert/strict';
import { createWorkspacePreviewHost } from '../src/shared/sandbox/workspace-preview-host.ts';
import { readAzureSandboxPrivateHttp } from '../src/shared/sandbox/azure-sandbox-private-http.ts';
import { WORKSPACE_PREVIEW_EXCHANGE_PATH } from '../src/shared/sandbox/workspace-preview-origin.ts';

const sessionId = '00000000-0000-4000-8000-000000000001';
const scope = { product: 'ai-workspace', tenantId: 'tenant', projectId: 'project', userId: 'owner' };
const platformOrigin = 'https://app.example.com';
const previewDomain = 'preview.example.net';
const base = 'https://' + sessionId + '.' + previewDomain;
const code = 'a'.repeat(43);
const credential = 'b'.repeat(43);
let now = 1_000;
let exchanged = false;
let active = true;
let member = true;
let credentialValid = true;
let changeOnRead = null;
let reads = 0;
let writes = '';
let raw = 'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nSet-Cookie: guest=1\r\nConnection: close\r\n\r\nOK';
const lease = { sessionId, scope, provider: 'fixture', providerVersion: 'v1', port: 3000, expiresAt: 61_000, state: 'active' };
const host = createWorkspacePreviewHost({ platformOrigin, previewDomain, now: () => now, dependencies: {
  async exchange(id, candidate) {
    if (id !== sessionId || candidate !== code || exchanged || !active) return null;
    exchanged = true;
    return { credential, scope, expiresAt: lease.expiresAt };
  },
  async authenticateCredential(id, candidate) {
    return id === sessionId && candidate === credential && exchanged && active && credentialValid ? scope : null;
  },
  async findLease() { return active ? lease : null; },
  async assertCanPreview() { if (!member) throw new Error('Fixture entitlement removed.'); },
  async read(candidate, path, method, signal) {
    reads++;
    assert.equal(candidate, lease);
    let release;
    const ready = new Promise((resolve) => { release = resolve; });
    const tunnel = {
      async write(bytes) { writes += Buffer.from(bytes).toString('utf8'); release(); },
      async *read() { await ready; yield Buffer.from(raw); },
      async close() {},
    };
    const response = await readAzureSandboxPrivateHttp(tunnel, candidate.port, path, method, signal);
    changeOnRead?.();
    return response;
  },
} });
const login = (origin = platformOrigin, body = 'code=' + code, url = base + WORKSPACE_PREVIEW_EXCHANGE_PATH) => host(new Request(url, {
  method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body,
}));
const get = (path = '/', headers = {}, method = 'GET') => host(new Request(base + path, {
  method, headers: { cookie: '__Host-mkety-preview=' + credential, ...headers },
}));
let passed = 0;
async function check(name, work) { await work(); passed++; console.log('PASS ' + name); }
await check('wrong origin and malformed exchange', async () => {
  assert.equal((await login('https://wrong.example.org')).status, 404);
  assert.equal((await login(platformOrigin, 'code=' + code + '&extra=1')).status, 404);
  assert.equal(exchanged, false);
});
await check('unauthenticated preview denied before tunnel', async () => {
  assert.equal((await get()).status, 404);
  assert.equal(reads, 0);
});
await check('one-time launch, host-only cookie and clean redirect', async () => {
  const result = await login();
  assert.equal(result.status, 303);
  assert.equal(result.headers.get('location'), '/');
  assert.match(result.headers.get('set-cookie'), /^__Host-mkety-preview=b{43}; Max-Age=60; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
  assert.equal((await login()).status, 404);
});
await check('authenticated host to gateway to private TCP read', async () => {
  const response = await get('/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'OK');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.match(response.headers.get('content-security-policy'), /worker-src 'none'/);
  assert.match(writes, /Host: 127\.0\.0\.1:3000/i);
  assert.doesNotMatch(writes, /cookie:|authorization:|b{43}/i);
});
await check('query token, exchange path, wrong host, write and service worker blocked', async () => {
  const before = reads;
  assert.equal((await get('/?token=' + credential)).status, 404);
  assert.equal((await get(WORKSPACE_PREVIEW_EXCHANGE_PATH)).status, 404);
  assert.equal((await host(new Request('https://wrong.example.org/', { headers: { cookie: '__Host-mkety-preview=' + credential } }))).status, 404);
  assert.equal((await get('/', {}, 'POST')).status, 404);
  assert.equal((await get('/', { 'service-worker': 'script' })).status, 404);
  assert.equal(reads, before);
});
await check('lease loss during private read discards the response', async () => {
  changeOnRead = () => { active = false; };
  assert.equal((await get()).status, 404);
  active = true;
  changeOnRead = null;
});
await check('credential rotation during private read discards the response', async () => {
  changeOnRead = () => { credentialValid = false; };
  assert.equal((await get()).status, 404);
  credentialValid = true;
  changeOnRead = null;
});
await check('entitlement removal during private read discards the response', async () => {
  changeOnRead = () => { member = false; };
  assert.equal((await get()).status, 404);
  member = true;
  changeOnRead = null;
});
await check('provider redirect and oversized response denied', async () => {
  raw = 'HTTP/1.1 302 Found\r\nLocation: https://example.org/\r\nContent-Length: 0\r\n\r\n';
  assert.equal((await get()).status, 404);
  raw = 'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 8000001\r\n\r\n';
  assert.equal((await get()).status, 404);
});
await check('expired lease denied before tunnel', async () => {
  now = lease.expiresAt;
  const before = reads;
  assert.equal((await get()).status, 404);
  assert.equal(reads, before);
});
console.log(`Passed ${passed} integrated offline preview checks; persistence and native TCP are fixtures.`);
