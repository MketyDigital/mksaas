export const WORKSPACE_PACKAGE_HOSTS = ['registry.npmjs.org','pypi.org','files.pythonhosted.org'] as const;
export function workspacePackageHostRules(enabled: boolean) {
  return enabled ? WORKSPACE_PACKAGE_HOSTS.map(pattern => ({ pattern, action: 'Allow' as const })) : [];
}
/** Exact read-back; no extra host, wildcard, secret transform or default allow. */
export function matchesWorkspacePackageHostRules(value: unknown, enabled: boolean) {
  if (value === undefined) return !enabled;
  if (!Array.isArray(value)) return false;
  const expected = workspacePackageHostRules(enabled);
  if (value.length !== expected.length) return false;
  return expected.every(rule => value.filter(item => item && typeof item === 'object' &&
    Object.keys(item).length === 2 && item.pattern === rule.pattern && item.action === rule.action).length === 1);
}
