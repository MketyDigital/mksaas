import type { SandboxScope } from './contracts';
import { createWorkspacePreviewGateway, type WorkspacePreviewGatewayDependencies } from './workspace-preview-gateway';
import { assertWorkspacePreviewOrigins, workspacePreviewSessionId, type WorkspacePreviewOrigins } from './workspace-preview-origin';

export const WORKSPACE_PREVIEW_EXCHANGE_PATH = '/.mkety-preview/session';
const cookieName = '__Host-mkety-preview';
const token = /^[A-Za-z0-9_-]{43}$/;

export interface WorkspacePreviewHostDependencies extends Omit<WorkspacePreviewGatewayDependencies, 'authenticate'> {
  exchange(sessionId: string, code: string, signal: AbortSignal): Promise<{
    credential: string; scope: SandboxScope; expiresAt: number;
  } | null>;
  authenticateCredential(sessionId: string, credential: string, signal: AbortSignal): Promise<SandboxScope | null>;
}

function extractCookie(request: Request) {
  const values = (request.headers.get('cookie') ?? '').split(';').map((s) => s.trim())
    .filter((s) => s.startsWith(cookieName + '=')).map((s) => s.slice(cookieName.length + 1));
  return values.length === 1 && token.test(values[0]) ? values[0] : null;
}

async function readCode(request: Request, signal: AbortSignal): Promise<string | null> {
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded' ||
      !request.body) return null;
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128) return null;
      parts.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Only the exact form-encoded one-time code is accepted.
    return /^code=[A-Za-z0-9_-]{43}$/.test(text) ? text.slice(5) : null;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Dedicated preview-host HTTP handler. No platform cookies or access tokens
 * are forwarded. Use top-level POST navigation so third-party cookies are
 * unnecessary. The exchange path is never served by guest code.
 */
export function createWorkspacePreviewHost(options: WorkspacePreviewOrigins & {
  dependencies: WorkspacePreviewHostDependencies;
  now?: () => number;
}) {
  assertWorkspacePreviewOrigins(options);
  const { dependencies } = options;
  const now = options.now ?? Date.now;
  const gateway = createWorkspacePreviewGateway({ ...options, dependencies: {
    ...dependencies,
    authenticate: async (request, sessionId, signal) => {
      const credential = extractCookie(request);
      return credential ? dependencies.authenticateCredential(sessionId, credential, signal) : null;
    },
  } });
  const headers = {
    'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  };
  const unavailable = () => new Response('Preview unavailable.', { status: 404, headers });
  return async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      const sessionId = workspacePreviewSessionId(options, url);
      if (!sessionId || url.search || url.hash) return unavailable();
      if (url.pathname !== WORKSPACE_PREVIEW_EXCHANGE_PATH) return gateway(request);
      if (request.method !== 'POST' || request.headers.get('origin') !== options.platformOrigin) return unavailable();
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
      const code = await readCode(request, signal);
      if (!code) return unavailable();
      signal.throwIfAborted();
      const receipt = await dependencies.exchange(sessionId, code, signal);
      if (!receipt || !token.test(receipt.credential)) return unavailable();
      await dependencies.assertCanPreview(receipt.scope, signal);
      const lease = await dependencies.findLease(sessionId, receipt.scope, signal);
      const seconds = Math.floor((Math.min(receipt.expiresAt, lease?.expiresAt ?? 0) - now()) / 1000);
      if (!lease || lease.sessionId !== sessionId || lease.state !== 'active' ||
          !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 120) return unavailable();
      signal.throwIfAborted();
      return new Response(null, { status: 303, headers: { ...headers, Location: '/',
        'Set-Cookie': cookieName + '=' + receipt.credential + '; Max-Age=' + seconds + '; Path=/; Secure; HttpOnly; SameSite=Lax' } });
    } catch { return unavailable(); }
  };
}
