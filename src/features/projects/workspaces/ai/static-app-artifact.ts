import type { CustomerDeploymentArtifact } from '@/features/deploy/server/providers/customer-deployment-artifact';

export interface StaticAppProposal {
  name: string;
  description: string;
  html: string;
}

const MAX_APP_HTML_BYTES = 48_000;
const APP_DOCUMENT_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'";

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

export function createStaticAppArtifact(
  proposal: StaticAppProposal,
  compatibilityDate = new Date().toISOString().slice(0, 10),
): CustomerDeploymentArtifact {
  const document = JSON.stringify(proposal.html);
  const source = `const documentHtml = ${document};\n\nexport default {\n  async fetch() {\n    return new Response(documentHtml, {\n      headers: {\n        'content-type': 'text/html; charset=utf-8',\n        'content-security-policy': ${JSON.stringify(APP_DOCUMENT_POLICY)},\n        'x-content-type-options': 'nosniff',\n        'referrer-policy': 'no-referrer'\n      }\n    });\n  }\n};\n`;

  return {
    mainModule: 'index.js',
    compatibilityDate,
    modules: [
      {
        name: 'index.js',
        source,
        contentType: 'application/javascript+module',
      },
    ],
  };
}
