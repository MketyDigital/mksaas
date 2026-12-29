import { Agent, request } from 'node:http';
import { Duplex, Readable, Writable } from 'node:stream';

export interface AzureSandboxPortTunnel {
  write(data: Uint8Array): Promise<void>;
  read(): AsyncIterable<Uint8Array>;
  close(): Promise<void>;
}

const MAX_RESPONSE_BYTES = 8_000_000;

/** Make a single fixed HTTP request over the native private TCP tunnel. There
 * is no DNS resolution, provider public URL, redirect following, or browser
 * header forwarding. The ordinary Node HTTP parser handles framing.
 */
export async function readAzureSandboxPrivateHttp(tunnel: AzureSandboxPortTunnel,
  port: number, path: string, method: 'GET' | 'HEAD', signal: AbortSignal): Promise<Response> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      (method !== 'GET' && method !== 'HEAD') || path.length > 2048 ||
      !path.startsWith('/') || path.startsWith('//') || /[\s\\?#]/.test(path)) {
    throw new Error('Invalid private sandbox HTTP request.');
  }
  signal.throwIfAborted();
  const readable = Readable.from(tunnel.read(), { objectMode: false });
  const writable = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return tunnel.write(new Uint8Array(chunk));
      }).then(() => callback(), (error: unknown) => callback(error instanceof Error ? error : new Error('Tunnel write failed.')));
    },
  });
  const socket = Duplex.from({ readable, writable });
  // A private SDK tunnel is the only connection this agent can create.
  const agent = new Agent({ keepAlive: false, maxSockets: 1 });
  agent.createConnection = () => socket;
  try {
    return await new Promise<Response>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, method, path, agent, signal, maxHeaderSize: 16_384,
        headers: { Connection: 'close', 'Accept-Encoding': 'identity' },
      }, (res) => {
        const contentType = res.headers['content-type'];
        const length = res.headers['content-length'];
        const encoding = res.headers['content-encoding'];
        if (res.statusCode !== 200 || typeof contentType !== 'string' ||
            (encoding && encoding !== 'identity') ||
            (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES))) {
          res.destroy();
          reject(new Error('Private sandbox HTTP response unavailable.'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy(new Error('Private sandbox HTTP response exceeds limit.'));
            reject(new Error('Private sandbox HTTP response exceeds limit.'));
          } else chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('aborted', () => reject(new Error('Incomplete private sandbox response.')));
        res.on('end', () => {
          try {
            signal.throwIfAborted();
            if (!res.complete || (method !== 'HEAD' && length !== undefined && Number(length) !== size)) {
              throw new Error('Incomplete private sandbox response.');
            }
            const body = method === 'HEAD' ? null : new Uint8Array(Buffer.concat(chunks, size));
            resolve(new Response(body, { status: 200, headers: { 'Content-Type': contentType } }));
          } catch (error) { reject(error); }
        });
      });
      req.on('error', reject);
      req.on('upgrade', (_response, stream) => {
        stream.destroy();
        reject(new Error('Private sandbox upgrade unavailable.'));
      });
      req.end();
    });
  } finally {
    agent.destroy();
    socket.destroy();
  }
}
