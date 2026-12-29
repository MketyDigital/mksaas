export const WORKSPACE_PREVIEW_EXCHANGE_PATH = '/.mkety-preview/session';

const sessionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export interface WorkspacePreviewOrigins {
  previewDomain: string;
  platformOrigin: string;
}

export function assertWorkspacePreviewOrigins(origins: WorkspacePreviewOrigins) {
  const platform = new URL(origins.platformOrigin);
  const domain = origins.previewDomain;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(domain) ||
      platform.protocol !== 'https:' || platform.origin !== origins.platformOrigin ||
      platform.port || platform.hostname === domain ||
      platform.hostname.endsWith('.' + domain) || domain.endsWith('.' + platform.hostname) ||
      platform.hostname.split('.').slice(-2).join('.') === domain.split('.').slice(-2).join('.')) {
    throw new Error('Preview requires an isolated HTTPS domain.');
  }
  // Deployment still requires verified distinct registrable domains and no
  // shared cookie scope. This conservative suffix check is not a PSL lookup.
}

export function workspacePreviewSessionHost(origins: WorkspacePreviewOrigins, sessionId: string) {
  assertWorkspacePreviewOrigins(origins);
  if (!sessionPattern.test(sessionId)) throw new Error('Invalid preview session.');
  return 'https://' + sessionId + '.' + origins.previewDomain;
}

export function workspacePreviewSessionId(origins: WorkspacePreviewOrigins, url: URL) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.endsWith('.' + origins.previewDomain)) return null;
  const candidate = url.hostname.slice(0, -(origins.previewDomain.length + 1));
  return sessionPattern.test(candidate) ? candidate : null;
}
