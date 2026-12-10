import Link from 'next/link';

import { AiStudioClient } from '@/features/projects/workspaces/ai/AiStudioClient';
import { requireProjectAccess } from '@/features/projects/server/access';
import { getProjectWorkspaceByKey } from '@/features/projects/workspaces/registry';
import { WorkspaceShell } from '@/features/projects/workspaces/WorkspaceShell';

export const dynamic = 'force-dynamic';

export default async function AiStudioPage({ params }: { params: Promise<{ tenant: string; project: string }> }) {
  const { project: projectSlug, tenant: tenantSlug } = await params;
  const access = await requireProjectAccess({ projectSlug, tenantSlug });

  if (access.status !== 'ok') {
    return <div className="p-8">{access.reason}</div>;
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
          projectName={access.project.name}
          projectSlug={access.project.slug}
          tenantSlug={access.tenant.slug}
        />
      </div>
    </WorkspaceShell>
  );
}
