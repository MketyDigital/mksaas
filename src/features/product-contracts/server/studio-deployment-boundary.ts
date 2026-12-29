/** An independently deployed Studio image must not expose the main application.
 * Unset role preserves the existing consolidated host behavior. Static framework
 * assets are handled outside the proxy; all sensitive routes keep their own auth. */
export function studioDeploymentAllowsRequest(url: URL, role: string | undefined): boolean {
  if (role !== 'studio') return true;
  if (url.pathname === '/api/health') return true;
  return url.origin === 'https://studio.mkety.com' &&
    (url.pathname === '/' || url.pathname === '/studio' || url.pathname.startsWith('/api/studio/'));
}
