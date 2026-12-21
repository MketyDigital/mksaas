import type { StaticSiteArtifact } from '@/features/deploy/server/providers/static-site-artifact';
import type { BuilderRevision } from './builder-revision';
import { verifyBuilderRevision } from './builder-export';

const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
};
const policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'";

/** Static-only conversion; source requiring compilation stays in ZIP/CPU execution. */
export async function createBuilderStaticArtifact(revision: BuilderRevision, expected: string): Promise<StaticSiteArtifact> {
  const verified = await verifyBuilderRevision(revision, expected);
  const files = verified.files.map(({ path, content }) => {
    const extension = path.split('.').pop()!.toLowerCase();
    const contentType = types[extension];
    if (!contentType || path.includes('..')) throw new Error('Source requires unsupported static deployment processing.');
    return { path, content, contentType };
  });
  files.push({ path: '_headers', contentType: 'text/plain; charset=utf-8',
    content: `/*\n  Content-Security-Policy: ${policy}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n` });
  return { files };
}
