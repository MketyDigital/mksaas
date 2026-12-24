/** @jest-environment node */

import { type AzureSandboxPortTunnel, readAzureSandboxPrivateHttp } from './azure-sandbox-private-http';

function tunnel(raw: string) {
  const writes: string[] = [];
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const target: AzureSandboxPortTunnel = {
    async write(data) { writes.push(Buffer.from(data).toString('utf8')); release(); },
    async *read() { await ready; yield Buffer.from(raw); },
    async close() {},
  };
  return { target, writes };
}

describe('native private sandbox HTTP bridge', () => {
  const signal = () => AbortSignal.timeout(2_000);

  it('uses a fixed loopback host and strips untrusted headers', async () => {
    const fixture = tunnel('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\nSet-Cookie: guest=1\r\nConnection: close\r\n\r\nOK');
    const response = await readAzureSandboxPrivateHttp(fixture.target, 3000, '/', 'GET', signal());
    expect(await response.text()).toBe('OK');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(fixture.writes.join('')).toMatch(/Host: 127\.0\.0\.1:3000/i);
    expect(fixture.writes.join('')).not.toMatch(/authorization:|cookie:/i);
  });

  it.each([
    'HTTP/1.1 302 Found\r\nLocation: https://example.org/\r\nContent-Length: 0\r\n\r\n',
    'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 8000001\r\n\r\n',
    'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 4\r\n\r\nOK',
  ])('rejects unsafe or incomplete upstream response', async (raw) => {
    await expect(readAzureSandboxPrivateHttp(tunnel(raw).target, 3000, '/', 'GET', signal())).rejects.toThrow();
  });

  it('rejects alternate destinations', async () => {
    const fixture = tunnel('');
    await expect(readAzureSandboxPrivateHttp(fixture.target, 3000, '//example.org/', 'GET', signal())).rejects.toThrow();
    expect(fixture.writes).toHaveLength(0);
  });
});
