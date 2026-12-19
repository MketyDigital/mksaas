import { Octokit } from 'octokit';
import { and, eq } from 'drizzle-orm';

import { requireProjectAccess } from '@/features/projects/server/access';
import { decodeGitHubTextFile, parseGitHubSourceSelection } from '@/features/projects/workspaces/ai/github-source';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { withRequestDatabase } from '@/shared/db/request';
import { accounts } from '@/shared/db/schema';

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export async function GET(_request: Request, context: { params: Promise<{ tenant: string; project: string }> }) {
  return withRequestDatabase(async (db) => {
    const { tenant: tenantSlug, project: projectSlug } = await context.params;
    const access = await requireProjectAccess({ tenantSlug, projectSlug });
    if (access.status !== 'ok') return json({ error: 'You do not have access to this project.' }, 403);
    if (!(await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' }))) {
      return json({ error: 'AI Workspace access is not enabled for this workspace.' }, 403);
    }

    const connection = await db.query.accounts.findFirst({
      where: and(eq(accounts.userId, access.session.user.id), eq(accounts.provider, 'github')),
      columns: { access_token: true },
    });
    if (!connection?.access_token) return json({ error: 'Connect your GitHub account to use repository files.' }, 401);

    try {
      const octokit = new Octokit({ auth: connection.access_token });
      const response = await octokit.rest.repos.listForAuthenticatedUser({
        type: 'all',
        sort: 'updated',
        per_page: 100,
      });
      return json({
        repositories: response.data.slice(0, 100).map((repository) => ({
          fullName: repository.full_name,
          defaultBranch: repository.default_branch,
          private: repository.private,
        })),
      });
    } catch {
      return json({ error: 'GitHub could not list repositories for the connected account.' }, 502);
    }
  });
}

export async function POST(request: Request, context: { params: Promise<{ tenant: string; project: string }> }) {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (contentLength > 2_000) return json({ error: 'Choose one repository file.' }, 413);
  return withRequestDatabase(async (db) => {
    const { tenant: tenantSlug, project: projectSlug } = await context.params;
    const access = await requireProjectAccess({ tenantSlug, projectSlug });
    if (access.status !== 'ok') return json({ error: 'You do not have access to this project.' }, 403);
    if (!(await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' }))) {
      return json({ error: 'AI Workspace access is not enabled for this workspace.' }, 403);
    }

    const selection = parseGitHubSourceSelection(await request.json().catch(() => null));
    if (!selection) return json({ error: 'Choose a valid GitHub repository file.' }, 400);

    const connection = await db.query.accounts.findFirst({
      where: and(eq(accounts.userId, access.session.user.id), eq(accounts.provider, 'github')),
      columns: { access_token: true },
    });
    if (!connection?.access_token) return json({ error: 'Connect your GitHub account to use repository files.' }, 401);

    try {
      const octokit = new Octokit({ auth: connection.access_token });
      const response = await octokit.rest.repos.getContent({
        owner: selection.owner,
        repo: selection.repository,
        path: selection.path,
      });
      const content = decodeGitHubTextFile(response.data);
      if (content === null) return json({ error: 'The selected file is binary, empty, or larger than 16 KB.' }, 422);
      return json({
        source: {
          name: `${selection.owner}/${selection.repository}/${selection.path}`,
          content,
        },
      });
    } catch {
      return json({ error: 'GitHub could not read that file. Check repository access and the path.' }, 502);
    }
  });
}
