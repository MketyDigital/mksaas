import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { finished } from 'node:stream/promises';

import { WORKSPACE_PREVIEW_EXCHANGE_PATH, type WorkspacePreviewOrigins, workspacePreviewSessionId } from '@/shared/sandbox/workspace-preview-origin';

export type PreviewRuntime = { origins: WorkspacePreviewOrigins; handle(request: Request): Promise<Response> };
const MAX_ACTIVE = 4;
const MAX_RESPONSE_BYTES = 8_000_000;
const forwarded = ['cookie', 'origin', 'content-type', 'sec-fetch-site', 'sec-fetch-dest', 'service-worker'] as const;

function deny(res: ServerResponse, status = 404) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'text/plain', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer', Connection: 'close' });
  res.end('Preview unavailable.');
}

function requestPath(req: IncomingMessage) {
  const path = req.url ?? '';
  if (!path.startsWith('/') || path.includes('//') || /[\s\\?#]/.test(path) || path.length > 2048) return null;
  try {
    if (!path.split('/').every(part => {
      const decoded = decodeURIComponent(part);
      return decoded !== '.' && decoded !== '..' && !/[\\/%\u0000-\u001f\u007f]/.test(decoded);
    })) return null;
    return path;
  } catch { return null; }
}

/** HTTP only behind a dedicated, approved TLS-terminating ingress. Never use
 * X-Forwarded-Host/Proto to construct a URL, or mount in the main application. */
export function createWorkspacePreviewHttpServer(runtime?: PreviewRuntime) {
  let active = 0;
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    if (req.method === 'GET' && req.url === '/healthz' && !req.headers['transfer-encoding'] &&
        (!req.headers['content-length'] || req.headers['content-length'] === '0')) {
      res.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ready', enabled: Boolean(runtime) }));
      return;
    }
    if (!runtime) { deny(res); return; }
    const host = req.headersDistinct.host;
    const path = requestPath(req);
    if (!path || host?.length !== 1 || !/^[a-z0-9.-]{1,253}$/.test(host[0]) ||
        req.headers.upgrade || req.headers['transfer-encoding'] ||
        forwarded.some(key => (req.headersDistinct[key]?.length ?? 0) > 1)) { deny(res); return; }
    const url = new URL('https://' + host[0] + path);
    if (!workspacePreviewSessionId(runtime.origins, url)) { deny(res); return; }
    const exchange = path === WORKSPACE_PREVIEW_EXCHANGE_PATH && req.method === 'POST';
    const length = req.headers['content-length'];
    if (exchange ? (!length || !/^\d{1,3}$/.test(length) || Number(length) < 1 || Number(length) > 128)
      : ((req.method !== 'GET' && req.method !== 'HEAD') || (length !== undefined && length !== '0'))) { deny(res); return; }
    if (active >= MAX_ACTIVE) { deny(res, 503); return; }
    active++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    const timer = setTimeout(() => { abort(); res.destroy(); }, 15_000);
    req.once('aborted', abort);
    res.once('close', abort);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      if (exchange) {
        for await (const chunk of req) {
          controller.signal.throwIfAborted();
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.length;
          if (size > 128 || size > Number(length)) throw new Error('Preview exchange exceeds limit.');
          chunks.push(bytes);
        }
        if (size !== Number(length)) throw new Error('Incomplete exchange.');
      }
      const headers = new Headers();
      for (const name of forwarded) {
        const value = req.headersDistinct[name]?.[0];
        if (value !== undefined) headers.set(name, value);
      }
      const request = new Request(url, { method: req.method, headers, signal: controller.signal,
        ...(exchange ? { body: Buffer.concat(chunks, size).toString('utf8') } : {}) });
      const response = await runtime.handle(request);
      controller.signal.throwIfAborted();
      if (![200, 303, 404].includes(response.status)) throw new Error('Unexpected preview response.');
      const body = req.method === 'HEAD' ? null : await response.arrayBuffer();
      if (body && body.byteLength > MAX_RESPONSE_BYTES) throw new Error('Preview response exceeds limit.');
      controller.signal.throwIfAborted();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body ? Buffer.from(body) : undefined);
      await finished(res, { cleanup: true });
    } catch {
      if (res.headersSent) res.destroy();
      else deny(res);
    } finally {
      clearTimeout(timer);
      req.removeListener('aborted', abort);
      res.removeListener('close', abort);
      active--;
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 5_000;
  server.keepAliveTimeout = 2_000;
  server.maxHeadersCount = 30;
  server.maxConnections = 32;
  server.on('upgrade', (_req, socket) => socket.destroy());
  return server;
}
