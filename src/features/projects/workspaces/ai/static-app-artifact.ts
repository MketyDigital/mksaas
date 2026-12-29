import type { StaticSiteArtifact } from '@/features/deploy/server/providers/static-site-artifact';

export interface StaticAppProposal {
  name: string;
  description: string;
  html: string;
}

const MAX_APP_HTML_BYTES = 48_000;
const APP_DOCUMENT_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'";

export function parseStaticAppProposal(value: unknown): StaticAppProposal | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const proposal = value as Record<string, unknown>;
  if (
    typeof proposal.name !== 'string' ||
    !proposal.name.trim() ||
    proposal.name.trim().length > 80 ||
    typeof proposal.description !== 'string' ||
    proposal.description.trim().length > 300 ||
    typeof proposal.html !== 'string' ||
    !proposal.html.trim() ||
    new TextEncoder().encode(proposal.html).byteLength > MAX_APP_HTML_BYTES
  ) {
    return null;
  }

  return {
    name: proposal.name.trim(),
    description: proposal.description.trim(),
    html: proposal.html.trim(),
  };
}

export function createStaticAppArtifact(proposal: StaticAppProposal): StaticSiteArtifact {
  return {
    files: [
      {
        path: 'index.html',
        content: proposal.html,
        contentType: 'text/html; charset=utf-8',
      },
      {
        path: '_headers',
        content: `/*\n  Content-Security-Policy: ${APP_DOCUMENT_POLICY}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n`,
        contentType: 'text/plain; charset=utf-8',
      },
    ],
  };
}
