/** Registry packages must be pinned with integrity; no git, local, workspace,
 * arbitrary URL or install-script execution by the package manager. */
export function assertRegistryPackageLock(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Package lock unavailable.');
  const lock = value as { lockfileVersion?: number; packages?: Record<string,unknown> };
  if (lock.lockfileVersion !== 3 || !lock.packages || Object.keys(lock.packages).length > 1000 ||
      !Object.hasOwn(lock.packages,'')) throw new Error('Package lock unavailable.');
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '') continue;
    if (!/^node_modules\/(?:@?[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(path) ||
        path.split('/').some(part=>part==='.'||part==='..') || !entry || typeof entry !== 'object') throw new Error('Package lock path unavailable.');
    const row = entry as { resolved?: string; integrity?: string; link?: boolean; inBundle?: boolean };
    if (row.link || row.inBundle || typeof row.resolved !== 'string' || typeof row.integrity !== 'string' ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(row.integrity)) throw new Error('Package integrity unavailable.');
    const url = new URL(row.resolved);
    if (url.origin !== 'https://registry.npmjs.org' || url.username || url.password || url.search || url.hash ||
        !url.pathname.endsWith('.tgz')) throw new Error('Package registry unavailable.');
  }
}
export function assertLockedPythonRequirements(value:string) {
  const lines=value.split(/\r?\n/).map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
  if (!lines.length || lines.length>200 || lines.some(line=>!/^[-A-Za-z0-9_.]+==[A-Za-z0-9.+!_-]+(?:\s+--hash=sha256:[a-f0-9]{64})+$/.test(line))) {
    throw new Error('Python requirements must pin every wheel and hash.');
  }
}
