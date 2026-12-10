const MAX_GITHUB_SOURCE_BYTES = 16_000;
const SAFE_GITHUB_COMPONENT = /^[A-Za-z0-9_.-]{1,100}$/;

export interface GitHubSourceSelection {
  owner: string;
  repository: string;
  path: string;
}

export function parseGitHubSourceSelection(value: unknown): GitHubSourceSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (
    typeof input.owner !== 'string' ||
    !SAFE_GITHUB_COMPONENT.test(input.owner) ||
    typeof input.repository !== 'string' ||
    !SAFE_GITHUB_COMPONENT.test(input.repository) ||
    typeof input.path !== 'string' ||
    !input.path.trim() ||
    input.path.length > 240 ||
    input.path.startsWith('/') ||
    input.path.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return null;
  }
  return { owner: input.owner, repository: input.repository, path: input.path };
}

export function decodeGitHubTextFile(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const file = value as Record<string, unknown>;
  if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string') return null;

  const compactBase64 = file.content.replace(/\s/g, '');
  if (compactBase64.length > Math.ceil((MAX_GITHUB_SOURCE_BYTES * 4) / 3) + 4) return null;
  try {
    const bytes = Uint8Array.from(atob(compactBase64), (character) => character.charCodeAt(0));
    if (!bytes.byteLength || bytes.byteLength > MAX_GITHUB_SOURCE_BYTES || bytes.includes(0)) return null;
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
