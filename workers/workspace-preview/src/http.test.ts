/** @jest-environment node */
import { request } from 'node:http';

import { createWorkspacePreviewHttpServer } from './http';

const sessionId = '00000000-0000-4000-8000-000000000001';
const previewDomain = 'preview.example.net';
const platformOrigin = 'https://app.example.com';
const host = sessionId + '.' + previewDomain;

it('serves only exact preview requests, never uses forwarded host or forwards platform credentials', async () => {
  const handle = jest.fn<Promise<Response>, [Request]>().mockImplementation(async req =>
    new Response(req.method === 'HEAD' ? null : 'fixture', { headers: { 'content-type': 'text/plain' } }));
  const server = createWorkspacePreviewHttpServer({ origins: { previewDomain, platformOrigin }, handle });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture server unavailable.');
  const call = (path: string, headers: Record<string, string>, method = 'GET', body?: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port: address.port, path, headers, method }, res => {
        res.resume(); res.once('end', () => resolve(res.statusCode ?? 0));
      });
      req.once('error', reject); req.end(body);
    });
  try {
    expect(await call('/healthz', { host: 'internal' })).toBe(200);
    expect(await call('/', { host: 'app.example.com', 'x-forwarded-host': host })).toBe(404);
    expect(await call('/api/auth/session?secret=fixture', { host })).toBe(404);
    expect(await call('/%2e%2e/index.html', { host })).toBe(404);
    expect(await call('/', { host }, 'POST', 'fixture')).toBe(404);
    expect(handle).not.toHaveBeenCalled();
    expect(await call('/index.html', { host, authorization: 'Bearer platform-fixture',
      'x-forwarded-host': 'untrusted.example', cookie: '__Host-mkety-preview=fixture' })).toBe(200);
    const received = handle.mock.calls[0][0];
    expect(received.url).toBe('https://' + host + '/index.html');
    expect(received.headers.get('authorization')).toBeNull();
    expect(received.headers.get('x-forwarded-host')).toBeNull();
    expect(received.headers.get('cookie')).toBe('__Host-mkety-preview=fixture');
    const body = 'code=' + 'a'.repeat(43);
    expect(await call('/.mkety-preview/session', { host, origin: platformOrigin,
      'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.length) }, 'POST', body)).toBe(200);
    expect(await handle.mock.calls[1][0].text()).toBe(body);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
