import type { SandboxScope } from './contracts';

const SESSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_BYTES = 8_000_000;
const MAX_PREVIEW_REQUEST_MS = 10_000;
const safeTypes = new Set([
  'text/html', 'text/css', 'text/plain', 'text/javascript', 'application/javascript',
  'application/json', 'application/wasm', 'image/png', 'image/jpeg', 'image/webp',
  'image/gif', 'image/svg+xml', 'image/x-icon', 'font/woff', 'font/woff2',
]);

export interface WorkspacePreviewLease {
  sessionId: string;
  scope: SandboxScope;
  provider: string;
  providerVersion: string;
  port: number;
  expiresAt: number;
  state: 'active' | 'revoked';
}

export interface WorkspacePreviewGatewayDependencies {
  /** Validate a host-only preview session credential; never trust a query token,
   * a browser-supplied user ID or a credential from another preview host.
   */
  authenticate(request: Request, sessionId: string, signal: AbortSignal): Promise<SandboxScope | null>;
  /** Durable exact-session lookup. Must not resolve a caller-supplied upstream URL. */
  findLease(sessionId: string, scope: SandboxScope, signal: AbortSignal): Promise<WorkspacePreviewLease | null>;
  /** Fresh project membership and execution entitlement check for every request. */
  assertCanPreview(scope: SandboxScope, signal: AbortSignal): Promise<void>;
  /** Trusted private ingress bridge: no redirect following, no browser headers,
   * no ambient credentials in the sandbox, and bound upstream response size.
   * The bridge must resolve the exact provider version and recorded native ID.
   */
  read(lease: WorkspacePreviewLease, path: string, method: 'GET' | 'HEAD', signal: AbortSignal): Promise<Response>;
}

function sameScope(a: SandboxScope, b: SandboxScope) {
  return a.product === 'ai-workspace' && b.product === a.product &&
    a.tenantId === b.tenantId && a.projectId === b.projectId && a.userId === b.userId;
}

function canonicalPath(path: string): boolean {
  if (path.length > 2048 || !path.startsWith('/') || path.includes('//')) return false;
  try {
    return path.split('/').every((part) => {
      const decoded = decodeURIComponent(part);
      return decoded !== '.' && decoded !== '..' && !/[\\/%\u0000-\u001f\u007f]/.test(decoded);
    });
  } catch {
    return false;
  }
}

function bounded<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new Error('Preview request expired.'));
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function readBody(response: Response, signal: AbortSignal): Promise<ArrayBuffer> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES)) {
    void response.body?.cancel().catch(() => {});
    throw new Error('Preview body exceeds limit.');
  }
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await bounded(signal, () => reader.read());
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BYTES) throw new Error('Preview body exceeds limit.');
      parts.push(value);
    }
    const output = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { output.set(part, offset); offset += part.byteLength; }
    return output.buffer;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Preview requests are served only on individual sandbox hosts on a dedicated
 * registrable domain, separate from the authenticated product. This gateway is
 * read-only HTTP; WebSocket, form submissions and redirects are not supported.
 * No handler is mounted or transport activated by this module.
 */
export function createWorkspacePreviewGateway(options: {
  previewDomain: string;
  platformOrigin: string;
  dependencies: WorkspacePreviewGatewayDependencies;
  now?: () => number;
}) {
  const { previewDomain, dependencies } = options;
  const platform = new URL(options.platformOrigin);
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(previewDomain) ||
      platform.protocol !== 'https:' || platform.origin !== options.platformOrigin ||
      platform.hostname === previewDomain || platform.hostname.endsWith('.' + previewDomain) ||
      previewDomain.endsWith('.' + platform.hostname)) {
    throw new Error('Preview requires an isolated HTTPS domain.');
  }
  // Deployment must additionally verify distinct registrable domains and no
  // shared Domain cookies; this suffix check is not a public-suffix validator.
  const now = options.now ?? Date.now;
  const securityHeaders = {
    'Cache-Control': 'private, no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': [
      "default-src 'none'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:", "font-src 'self'", "connect-src 'self'", "media-src 'self'",
      "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-src 'none'",
      "worker-src 'none'", "manifest-src 'none'",
      'frame-ancestors ' + platform.origin, 'sandbox allow-scripts allow-same-origin',
    ].join('; '),
  };
  const unavailable = () => new Response('Preview unavailable.', { status: 404, headers: securityHeaders });

  return async function gateway(request: Request): Promise<Response> {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(MAX_PREVIEW_REQUEST_MS)]);
    try {
      const url = new URL(request.url);
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          url.search || url.hash || !canonicalPath(url.pathname) ||
          (request.method !== 'GET' && request.method !== 'HEAD') ||
          request.headers.has('upgrade') || request.headers.has('service-worker') ||
          request.headers.get('sec-fetch-dest') === 'serviceworker' ||
          (request.headers.get('sec-fetch-site') === 'cross-site' &&
            !['iframe', 'document'].includes(request.headers.get('sec-fetch-dest') ?? ''))) return unavailable();
      if (!url.hostname.endsWith('.' + previewDomain)) return unavailable();
      const sessionId = url.hostname.slice(0, -(previewDomain.length + 1));
      if (!SESSION_ID.test(sessionId)) return unavailable();
      const scope = await bounded(signal, () => dependencies.authenticate(request, sessionId, signal));
      if (!scope || scope.product !== 'ai-workspace') return unavailable();
      const assertLease = async () => {
        const lease = await bounded(signal, () => dependencies.findLease(sessionId, scope, signal));
        const time = now();
        if (!lease || lease.sessionId !== sessionId || !sameScope(lease.scope, scope) ||
            lease.state !== 'active' || !Number.isSafeInteger(time) || time < 0 ||
            !Number.isSafeInteger(lease.expiresAt) || lease.expiresAt <= time ||
            !Number.isSafeInteger(lease.port) || lease.port < 1024 || lease.port > 65535 ||
            !lease.provider || !lease.providerVersion) throw new Error('Preview lease unavailable.');
        await bounded(signal, () => dependencies.assertCanPreview(scope, signal));
        if (now() >= lease.expiresAt) throw new Error('Preview expired.');
        return lease;
      };
      const lease = await assertLease();
      const method = request.method as 'GET' | 'HEAD';
      const upstream = await bounded(signal, () => dependencies.read(lease, url.pathname, method, signal));
      const type = upstream.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (upstream.redirected || upstream.status !== 200 || !type || !safeTypes.has(type)) {
        void upstream.body?.cancel().catch(() => {});
        return unavailable();
      }
      if (method === 'HEAD') void upstream.body?.cancel().catch(() => {});
      const bytes = method === 'HEAD' ? null : await readBody(upstream, signal);
      // Recheck durable state after the provider read. Cancellation or access
      // removal during the read prevents serving bytes to the browser.
      const currentScope = await bounded(signal, () => dependencies.authenticate(request, sessionId, signal));
      if (!currentScope || !sameScope(scope, currentScope)) return unavailable();
      const current = await assertLease();
      if (current.provider !== lease.provider || current.providerVersion !== lease.providerVersion ||
          current.port !== lease.port || current.expiresAt !== lease.expiresAt) return unavailable();
      signal.throwIfAborted();
      // Never relay upstream cookies, redirects, CORS or authentication headers.
      return new Response(bytes, {
        status: 200, headers: { ...securityHeaders, 'Content-Type': type },
      });
    } catch {
      return unavailable();
    }
  };
}
