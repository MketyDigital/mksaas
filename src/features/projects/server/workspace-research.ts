import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { assertPublicHttpsUrl } from '@/shared/security/outbound-url';

const hosts = ['raw.githubusercontent.com', 'registry.npmjs.org', 'pypi.org', 'learn.microsoft.com', 'developer.mozilla.org', 'docs.github.com', 'ai-sdk.dev'];
/** Fixed public documentation origins only, no arbitrary DNS, redirects,
 * credentials, cookies, remote scripts or HTML rendering. */
export async function retrieveWorkspaceReference(raw: string, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  if (raw.length > 1800) throw new Error('Reference URL too long.');
  const url = assertPublicHttpsUrl(raw, { allowedHosts: hosts });
  if (!hosts.includes(url.hostname) || url.hash || url.search || url.pathname === '/' ||
      (url.hostname === 'pypi.org' && !/^\/pypi\/[a-zA-Z0-9_.-]+\/json$/.test(url.pathname))) throw new Error('Reference URL unavailable.');
  const response = await fetcher(url, { method: 'GET', redirect: 'error', signal, credentials: 'omit',
    headers: { Accept: 'text/plain, text/markdown, application/json, text/html;q=0.5' } });
  const type = response.headers.get('content-type')?.split(';')[0]?.toLowerCase();
  if (!response.ok || !response.body || !type || !['text/plain','text/markdown','application/json','text/html'].includes(type)) throw new Error('Reference unavailable.');
  const length = response.headers.get('content-length');
  const bytes = await readPrivateObject(response.body, length === null ? undefined : Number(length), 256_000, signal);
  let content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (type === 'text/html') content = content.replace(/<!--[\s\S]*?-->|<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!content.trim() || content.includes('\0')) throw new Error('Reference empty.');
  const encoded = new TextEncoder().encode(content);
  const truncated = encoded.byteLength > 15_000;
  content = truncated ? new TextDecoder().decode(encoded.slice(0, 15_000)) + '\n[Reference truncated]' : content;
  return { name: url.toString().slice(0, 200), content, url: url.toString(), truncated };
}
