import { and, eq } from 'drizzle-orm';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { z } from 'zod';

import type { Database } from '@/shared/db';
import { aiProviderConnections, projects, workspaceGithubWrites } from '@/shared/db/schema';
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
const writablePath = filePath.refine((path) => path.split('/').every((part) => !part.startsWith('.') && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part)) &&
  /\.(ts|tsx|js|jsx|css|html|md|txt|json|py|sql)$/.test(path) && !/(^|\/)(package-lock\.json|package\.json|tsconfig\.json|Dockerfile|Makefile)$/i.test(path));
export const workspaceGithubWriteInput = z.strictObject({
  operationKey: z.uuid(), connectionId: z.uuid(), base: sha, title: z.string().trim().min(1).max(100), createPullRequest: z.boolean(),
  confirmed: z.literal(true), changes: z.array(z.strictObject({
    path: writablePath, expectedBlob: sha.nullable(), content: z.string().max(16000).refine((value) => !value.includes('\0')),
  })).min(1).max(5),
}).superRefine((value, ctx) => {
  const paths = value.changes.map(({ path }) => path);
  if (new Set(paths).size !== paths.length || paths.some((path) => paths.some((other) => other !== path && other.startsWith(path + '/')))) ctx.addIssue({code:'custom',message:'Conflicting paths.'});
  if (new TextEncoder().encode(JSON.stringify(value.changes)).byteLength > 48000) ctx.addIssue({code:'custom',message:'Patch exceeds limit.'});
});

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
async function open(config: Config, signal: AbortSignal, fetcher: typeof fetch = fetch, writable = false) {
  const auth = jwt(config.appId, config.privateKey);
  const grant = z.object({ token: z.string().min(10).max(4096) }).parse(await github('/app/installations/' + config.installationId + '/access_tokens',
    auth, signal, 'POST', { repository_ids: [Number(config.repositoryId)], permissions: writable ? { contents: 'write', pull_requests: 'write', metadata: 'read' } : { contents: 'read', checks: 'read', metadata: 'read' } }, fetcher));
  const base = '/repos/' + enc(config.owner) + '/' + enc(config.repository);
  const read = (path: string) => github(base + path, grant.token, signal, 'GET', undefined, fetcher);
  const repo = repoInfo.parse(await read(''));
  if (String(repo.id) !== config.repositoryId || repo.full_name.toLowerCase() !== (config.owner + '/' + config.repository).toLowerCase()) throw new Error('GitHub repository identity changed.');
  const write = (path: string, body: unknown) => { if (!writable) throw new Error('Read-only GitHub grant.'); return github(base + path, grant.token, signal, 'POST', body, fetcher); };
  return { read, write, repo };
}
export function createWorkspaceGithub(database: Database, scope: Scope, fetcher: typeof fetch = fetch) {
  return {
    async configuration() {
      const rows = await database.select({ id: aiProviderConnections.id, metadata: aiProviderConnections.metadata })
        .from(aiProviderConnections).where(and(scopeWhere(scope), eq(aiProviderConnections.status, 'active'))).limit(2);
      if (rows.length !== 1) return null;
      const parsed = metadata.safeParse(rows[0]!.metadata);
      return parsed.success ? { id: rows[0]!.id, ...parsed.data } : null;
    },
    async configure(raw: unknown, actor: string, signal: AbortSignal, authorize: () => Promise<void>) {
      const input = config.parse(raw);
      if (!actor || !Number.isSafeInteger(Number(input.repositoryId))) throw new Error('GitHub configuration unavailable.');
      await open(input, signal, fetcher);
      await authorize();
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
    async publish(raw: unknown, actor: string, signal: AbortSignal, authorize: () => Promise<void>) {
      const input = workspaceGithubWriteInput.parse(raw);
      const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const operation = and(eq(workspaceGithubWrites.tenantId, scope.tenantId), eq(workspaceGithubWrites.projectId, scope.projectId), eq(workspaceGithubWrites.operationKey, input.operationKey));
      const receipt = (row: typeof workspaceGithubWrites.$inferSelect) => ({ status: row.status, branch: row.branch, base: row.baseSha, commit: row.commitSha, pullUrl: row.pullUrl });
      const [prior] = await database.select().from(workspaceGithubWrites).where(operation);
      if (prior) {
        if (prior.proposalSha256 !== digest || prior.approvedBy !== actor || prior.connectionId !== input.connectionId) throw new Error('GitHub operation conflict.');
        await authorize();
        return receipt(prior);
      }
      const [connection] = await database.select().from(aiProviderConnections)
        .where(and(scopeWhere(scope), eq(aiProviderConnections.id,input.connectionId),eq(aiProviderConnections.status,'active')));
      if (!connection?.secretRef) throw new Error('GitHub approval unavailable.');
      const { read, write, repo } = await open(config.parse({...metadata.parse(connection.metadata),privateKey:(await decryptConnectionSecret(connection.secretRef)).privateKey}),signal,fetcher,true);
      if (repo.archived) throw new Error('Repository is archived.');
      const check = async () => {
        await authorize();
        const [current] = await database.select({id:aiProviderConnections.id}).from(aiProviderConnections)
          .where(and(scopeWhere(scope),eq(aiProviderConnections.id,connection.id),eq(aiProviderConnections.status,'active')));
        if (!current) throw new Error('GitHub approval changed.');
        signal.throwIfAborted();
      };
      const assertBase = async () => {
        if (z.object({sha}).parse(await read('/commits/'+enc(repo.default_branch))).sha !== input.base) throw new Error('Default branch advanced; review a new proposal.');
      };
      await check(); await assertBase();
      const baseTree = z.object({tree:z.object({sha})}).parse(await read('/git/commits/'+input.base)).tree.sha;
      const tree = z.object({truncated:z.boolean(),tree:z.array(z.object({path:z.string(),mode:z.string(),type:z.string(),sha}))}).parse(await read('/git/trees/'+baseTree+'?recursive=1'));
      if (tree.truncated) throw new Error('Repository tree exceeds patch review limit.');
      const entries = new Map(tree.tree.map(item=>[item.path,item]));
      for (const change of input.changes) {
        const entry=entries.get(change.path);
        if (change.expectedBlob === null ? Boolean(entry) : (!entry || entry.type!=='blob' || entry.mode!=='100644' || entry.sha!==change.expectedBlob)) throw new Error('File base changed.');
        const parts=change.path.split('/');
        for(let i=1;i<parts.length;i++){const parent=entries.get(parts.slice(0,i).join('/'));if(parent&&parent.type!=='tree')throw new Error('Unsafe parent path.');}
      }
      const branch='mkety-workspace/'+input.operationKey;
      if (repo.default_branch===branch) throw new Error('Cannot modify default branch.');
      const [claim] = await database.insert(workspaceGithubWrites).values({...scope,operationKey:input.operationKey,connectionId:connection.id,approvedBy:actor,
        proposalSha256:digest,branch,baseSha:input.base}).onConflictDoNothing().returning();
      if (!claim) throw new Error('GitHub operation already claimed. Refresh status.');
      try {
        await check();
        const updatedTree=z.object({sha}).parse(await write('/git/trees',{base_tree:baseTree,tree:input.changes.map(({path,content})=>({path,mode:'100644',type:'blob',content}))})).sha;
        await check();
        const commit=z.object({sha}).parse(await write('/git/commits',{message:input.title,tree:updatedTree,parents:[input.base]})).sha;
        await check(); await assertBase(); await check();
        await write('/git/refs',{ref:'refs/heads/'+branch,sha:commit});
        await database.update(workspaceGithubWrites).set({commitSha:commit}).where(operation);
        let pullUrl:string|null=null;
        if(input.createPullRequest){
          await check();
          const pull=z.object({html_url:z.string().url(),number:z.number().int().positive()}).parse(await write('/pulls',{title:input.title,head:branch,base:repo.default_branch,draft:true,body:'Explicitly approved Mkety Workspace patch. Review all changes before merging.'}));
          if(pull.html_url!=='https://github.com/'+repo.full_name+'/pull/'+pull.number)throw new Error('Unexpected pull request identity.');
          pullUrl=pull.html_url;
        }
        const [completed]=await database.update(workspaceGithubWrites).set({status:'completed',commitSha:commit,pullUrl,finishedAt:new Date()}).where(operation).returning();
        await authorize();
        return receipt(completed!);
      } catch {
        const [uncertain]=await database.update(workspaceGithubWrites).set({status:'unknown',finishedAt:new Date()}).where(and(operation,eq(workspaceGithubWrites.status,'claimed'))).returning();
        if(!uncertain)throw new Error('GitHub write outcome unavailable.');
        await authorize();
        return receipt(uncertain);
      }
    },
    async read(raw: unknown, signal: AbortSignal, authorize: () => Promise<void>) {
      const input = query.parse(raw);
      const rows = await database.select().from(aiProviderConnections).where(and(scopeWhere(scope), eq(aiProviderConnections.status, 'active'))).limit(2);
      if (rows.length !== 1 || !rows[0]?.secretRef) throw new Error('GitHub App unavailable.');
      const row = rows[0];
      const { read, repo } = await open(config.parse({ ...metadata.parse(row.metadata), privateKey: (await decryptConnectionSecret(row.secretRef!)).privateKey }), signal, fetcher);
      await authorize();
      let result: unknown;
      if (input.action === 'tree') {
        const commit = input.commit ?? z.object({ sha }).parse(await read('/commits/' + enc(repo.default_branch))).sha;
        const root = z.object({tree:z.object({sha})}).parse(await read('/git/commits/'+commit)).tree.sha;
        const tree = z.object({ truncated: z.boolean(), tree: z.array(z.object({ path: filePath, type: z.enum(['blob','tree','commit']), sha, size: z.number().optional() })).max(10000) })
          .parse(await read('/git/trees/' + root + '?recursive=1'));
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
