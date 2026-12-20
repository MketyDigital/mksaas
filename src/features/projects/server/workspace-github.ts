import { and, eq } from 'drizzle-orm';
import { createPrivateKey, sign } from 'node:crypto';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { aiProviderConnections, projects } from '@/shared/db/schema';
import { readPrivateObject } from '@/shared/infrastructure/read-private-object';
import { decryptConnectionSecret, encryptConnectionSecret } from '@/shared/security/connection-secrets';

const id = z.string().regex(/^[1-9][0-9]{0,15}$/);
const component = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const filePath = z.string().min(1).max(240).refine((p) => !p.includes('\\') && !/[\x00-\x1f]/.test(p) && p.split('/').every((s) => s && s !== '.' && s !== '..'));
const metadata = z.object({ appId: id, installationId: id, repositoryId: id, owner: component, repository: component });
const config = metadata.extend({ privateKey: z.string().min(100).max(16000) }).strict();
const query = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('tree'), commit: sha.optional() }),
  z.strictObject({ action: z.literal('file'), commit: sha, path: filePath }),
  z.strictObject({ action: z.literal('compare'), base: sha, head: sha }),
  z.strictObject({ action: z.literal('checks'), commit: sha }),
]);
export const workspaceGithubReadInput = query;
type Config = z.infer<typeof config>;
type Scope = { tenantId: string; projectId: string };
const enc = encodeURIComponent;
const segmentPath = (path: string) => path.split('/').map(enc).join('/');
function scopeWhere(scope: Scope) {
  return and(eq(aiProviderConnections.tenantId, scope.tenantId), eq(aiProviderConnections.projectId, scope.projectId),
    eq(aiProviderConnections.providerKey, 'github'), eq(aiProviderConnections.mode, 'workspace-github-app'));
}
function jwt(appId: string, key: string) {
  const privateKey = createPrivateKey(key);
  if (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('GitHub App key unavailable.');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url') + '.' +
    Buffer.from(JSON.stringify({ iat: now - 30, exp: now + 480, iss: appId })).toString('base64url');
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
}
async function github(path: string, token: string, signal: AbortSignal, method = 'GET', body?: unknown, fetcher: typeof fetch = fetch) {
  const response = await fetcher('https://api.github.com' + path, { method, redirect: 'error', signal, credentials: 'omit',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok || !response.body) throw new Error('GitHub App request unavailable.');
  const bytes = await readPrivateObject(response.body, undefined, 1_000_000, signal);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
}
const repoInfo = z.object({ id: z.number().int().positive(), full_name: z.string(), default_branch: z.string().min(1).max(200), archived: z.boolean() });
async function open(config: Config, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const auth = jwt(config.appId, config.privateKey);
  const grant = z.object({ token: z.string().min(10).max(4096) }).parse(await github('/app/installations/' + config.installationId + '/access_tokens',
    auth, signal, 'POST', { repository_ids: [Number(config.repositoryId)], permissions: { contents: 'read', checks: 'read', metadata: 'read' } }, fetcher));
  const base = '/repos/' + enc(config.owner) + '/' + enc(config.repository);
  const read = (path: string) => github(base + path, grant.token, signal, 'GET', undefined, fetcher);
  const repo = repoInfo.parse(await read(''));
  if (String(repo.id) !== config.repositoryId || repo.full_name.toLowerCase() !== (config.owner + '/' + config.repository).toLowerCase()) throw new Error('GitHub repository identity changed.');
  return { read, repo };
}
export function createWorkspaceGithub(database: Database, scope: Scope) {
  return {
    async configuration() {
      const rows = await database.select({ id: aiProviderConnections.id, metadata: aiProviderConnections.metadata })
        .from(aiProviderConnections).where(and(scopeWhere(scope), eq(aiProviderConnections.status, 'active'))).limit(2);
      if (rows.length !== 1) return null;
      const parsed = metadata.safeParse(rows[0]!.metadata);
      return parsed.success ? { id: rows[0]!.id, ...parsed.data } : null;
    },
    async configure(raw: unknown, actor: string, signal: AbortSignal) {
      const input = config.parse(raw);
      if (!actor || !Number.isSafeInteger(Number(input.repositoryId))) throw new Error('GitHub configuration unavailable.');
      await open(input, signal);
      const { privateKey, ...selection } = input;
      const secretRef = await encryptConnectionSecret({ privateKey });
      await database.transaction(async (tx) => {
        const [project] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, scope.projectId), eq(projects.tenantId, scope.tenantId))).for('update');
        if (!project) throw new Error('Project unavailable.');
        await tx.update(aiProviderConnections).set({ status: 'disabled', updatedAt: new Date() }).where(scopeWhere(scope));
        await tx.insert(aiProviderConnections).values({ ...scope, providerKey: 'github', mode: 'workspace-github-app', status: 'active', secretRef,
          metadata: { ...selection, approvedBy: actor, approvedAt: new Date().toISOString() } });
      });
    },
    async disable() {
      await database.update(aiProviderConnections).set({ status: 'disabled', updatedAt: new Date() }).where(scopeWhere(scope));
    },
    async read(raw: unknown, signal: AbortSignal, authorize: () => Promise<void>) {
      const input = query.parse(raw);
      const rows = await database.select().from(aiProviderConnections).where(and(scopeWhere(scope), eq(aiProviderConnections.status, 'active'))).limit(2);
      if (rows.length !== 1 || !rows[0]?.secretRef) throw new Error('GitHub App unavailable.');
      const row = rows[0];
      const { read, repo } = await open(config.parse({ ...metadata.parse(row.metadata), privateKey: (await decryptConnectionSecret(row.secretRef!)).privateKey }), signal);
      await authorize();
      let result: unknown;
      if (input.action === 'tree') {
        const commit = input.commit ?? z.object({ sha }).parse(await read('/commits/' + enc(repo.default_branch))).sha;
        const tree = z.object({ truncated: z.boolean(), tree: z.array(z.object({ path: filePath, type: z.enum(['blob','tree','commit']), sha, size: z.number().optional() })).max(10000) })
          .parse(await read('/git/trees/' + commit + '?recursive=1'));
        result = { commit, defaultBranch: repo.default_branch, truncated: tree.truncated || tree.tree.length > 500, entries: tree.tree.slice(0,500) };
      } else if (input.action === 'file') {
        const file = z.object({ type: z.literal('file'), encoding: z.literal('base64'), content: z.string().max(24000), sha }).parse(await read('/contents/' + segmentPath(input.path) + '?ref=' + input.commit));
        const bytes = Buffer.from(file.content.replace(/\s/g,''),'base64');
        if (!bytes.length || bytes.length > 16000 || bytes.includes(0)) throw new Error('GitHub text source unavailable.');
        result = { name: (repo.full_name + '/' + input.path).slice(0,200), content: new TextDecoder('utf-8',{fatal:true}).decode(bytes), commit: input.commit, blob: file.sha };
      } else if (input.action === 'compare') {
        const comparison = z.object({ status: z.string(), ahead_by: z.number(), behind_by: z.number(), files: z.array(z.object({
          filename: filePath, status: z.string(), additions: z.number(), deletions: z.number(), patch: z.string().optional(),
        })).optional() }).parse(await read('/compare/' + input.base + '...' + input.head + '?per_page=1'));
        result = { status: comparison.status, ahead: comparison.ahead_by, behind: comparison.behind_by,
          files: (comparison.files ?? []).slice(0,50).map(({patch,...file})=>({...file, patch:patch?.slice(0,4000)})), truncated: (comparison.files?.length ?? 0)>50 };
      } else {
        const checks = z.object({ total_count: z.number(), check_runs: z.array(z.object({ name:z.string(), status:z.string(), conclusion:z.string().nullable() })) }).parse(await read('/commits/' + input.commit + '/check-runs?per_page=50'));
        result = { commit: input.commit, checks: checks.check_runs, truncated: checks.total_count > checks.check_runs.length };
      }
      await authorize();
      const [current] = await database.select({ id: aiProviderConnections.id }).from(aiProviderConnections)
        .where(and(scopeWhere(scope), eq(aiProviderConnections.id,row.id),eq(aiProviderConnections.status,'active')));
      if (!current) throw new Error('GitHub approval changed.');
      return result;
    },
  };
}
