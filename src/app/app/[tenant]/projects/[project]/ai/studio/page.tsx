import Link from 'next/link';

import { getDeployFoundationState } from '@/features/deploy/server/queries';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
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

  const deployState = await getDeployFoundationState(access.tenant.id, access.project.id);
  const canRequestPreview =
    access.canManage && (await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.deploy' }));
  const previewEnvironments = deployState.environments
    .filter((environment) => !environment.protected && environment.kind !== 'production')
    .map((environment) => ({
      id: environment.id,
      label: `${deployState.applications.find((application) => application.id === environment.applicationId)?.name ?? 'App'} · ${environment.name}`,
    }));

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
          canRequestPreview={canRequestPreview}
          projectName={access.project.name}
          projectSlug={access.project.slug}
          previewEnvironments={previewEnvironments}
          tenantSlug={access.tenant.slug}
        />
      </div>
    </WorkspaceShell>
  );
}
