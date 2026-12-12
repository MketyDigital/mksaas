import Link from 'next/link';

import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { AiStudioClient } from '@/features/projects/workspaces/ai/AiStudioClient';
import { requireProjectAccess } from '@/features/projects/server/access';
import { getProjectWorkspaceByKey } from '@/features/projects/workspaces/registry';
import { WorkspaceShell } from '@/features/projects/workspaces/WorkspaceShell';

export const dynamic = 'force-dynamic';

export default async function AiStudioPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenant: string; project: string }>;
  searchParams: Promise<{ published?: string }>;
}) {
  const { project: projectSlug, tenant: tenantSlug } = await params;
  const { published } = await searchParams;
  const access = await requireProjectAccess({ projectSlug, tenantSlug });

  if (access.status !== 'ok') {
    return <div className="p-8">{access.reason}</div>;
  }

  const [canPublishStaticSite, canCreateAgents] = await Promise.all([
    access.canManage ? hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.deploy' }) : false,
    access.canManage ? hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' }) : false,
  ]);
  let safePublishedUrl: string | undefined;
  if (published) {
    try {
      const url = new URL(published);
      if (url.protocol === 'https:' && url.hostname.endsWith('.pages.dev')) safePublishedUrl = url.toString();
    } catch {
      safePublishedUrl = undefined;
    }
  }

  return (
    <WorkspaceShell
      projectName={access.project.name}
      projectSlug={access.project.slug}
      tenantSlug={access.tenant.slug}
      workspace={getProjectWorkspaceByKey('ai')}
    >
      <div className="space-y-5">
        <Link
          href={`/app/${access.tenant.slug}/projects/${access.project.slug}/ai`}
          className="text-sm font-medium text-primary hover:underline"
        >
          ← Back to AI Workspace
        </Link>
        <AiStudioClient
          canCreateAgents={canCreateAgents}
          canPublishStaticSite={canPublishStaticSite}
          publishedUrl={safePublishedUrl}
          projectName={access.project.name}
          projectSlug={access.project.slug}
          tenantSlug={access.tenant.slug}
        />
      </div>
    </WorkspaceShell>
  );
}
