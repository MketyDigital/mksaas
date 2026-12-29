const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'";
export const builderResponseHeaders = `/*\n  Content-Security-Policy: ${policy}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n`;

export interface StaticSiteFile {
  path: string;
  content: string;
  contentType: string;
}

export interface StaticSiteArtifact {
  files: StaticSiteFile[];
}

const MAX_FILES = 41;
const MAX_BYTES = 1_000_000;
const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

export function parseStaticSiteArtifact(value: unknown): StaticSiteArtifact {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Static site artifact is invalid.');
  }
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.files) || raw.files.length < 1 || raw.files.length > MAX_FILES) {
    throw new Error('Static site artifact has an invalid file count.');
  }
  const seen = new Set<string>();
  let totalBytes = 0;
  const files = raw.files.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Static site file is invalid.');
    const item = entry as Record<string, unknown>;
    const path = typeof item.path === 'string' ? item.path : '';
    const content = typeof item.content === 'string' ? item.content : '';
    const contentType = typeof item.contentType === 'string' ? item.contentType : '';
    if (!path || path.startsWith('/') || path.includes('..') || !SAFE_PATH.test(path)) {
      throw new Error('Static site artifact contains an unsafe file path.');
    }
    if (seen.has(path.toLowerCase())) throw new Error('Static site artifact contains a duplicate file.');
    seen.add(path.toLowerCase());
    const types: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8' };
    const expected = types[path.split('.').pop()!.toLowerCase()];
    if (contentType !== 'text/plain; charset=utf-8' && contentType !== expected) {
      throw new Error('Static site artifact contains an unsupported file type.');
    }
    if (path === 'index.html' && (!content.trim() || contentType !== 'text/html; charset=utf-8')) throw new Error('Static site artifact contains an empty file.');
    totalBytes += new TextEncoder().encode(content).byteLength;
    return { path, content, contentType };
  });
  if (!files.some((file) => file.path === 'index.html')) throw new Error('Static site artifact must include index.html.');
  if (totalBytes > MAX_BYTES) throw new Error('Static site artifact exceeds the 1 MiB limit.');
  return { files };
}
