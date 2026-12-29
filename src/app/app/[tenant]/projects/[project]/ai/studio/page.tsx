import Link from 'next/link';

import { getWorkspaceMeteredChatOptions } from '@/features/ai-runtime/server/workspace-metered-chat';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { requireProjectAccess } from '@/features/projects/server/access';
import { AiStudioClient } from '@/features/projects/workspaces/ai/AiStudioClient';
import { workspaceSandboxPreviewConfig } from '@/features/projects/workspaces/ai/workspace-sandbox-preview-config';
import { WorkspaceBuilderPanel } from '@/features/projects/workspaces/ai/WorkspaceBuilderPanel';
import { SavedWorkspaceChats } from '@/features/projects/workspaces/ai/SavedWorkspaceChats';
import { getProjectWorkspaceByKey } from '@/features/projects/workspaces/registry';
import { WorkspaceShell } from '@/features/projects/workspaces/WorkspaceShell';
import { env } from '@/shared/lib/env';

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

  const [canPublishStaticSite, canUseAi] = await Promise.all([
    access.canManage ? hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.deploy' }) : false,
    hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' }),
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
        {env.ENABLE_AI_FEATURES && canUseAi && process.env.MKETY_WORKSPACE_SAVED_CHAT_ENABLED === 'true' ? (
          <SavedWorkspaceChats key={access.project.id + ':' + access.session.user.id} tenantSlug={access.tenant.slug} projectSlug={access.project.slug} nativeSearchAvailable={Boolean(getWorkspaceMeteredChatOptions()?.nativeSearch)} projectToolsAvailable={Boolean(getWorkspaceMeteredChatOptions()?.tools)} voiceAvailable={process.env.MKETY_WORKSPACE_VOICE_ENABLED === 'true'} researchAvailable={process.env.MKETY_WORKSPACE_RESEARCH_ENABLED === 'true'} githubAvailable={access.canManage && process.env.MKETY_WORKSPACE_GITHUB_APP_ENABLED === 'true'} pdfAvailable={process.env.MKETY_WORKSPACE_PDF_ENABLED === 'true'} libraryAvailable={process.env.MKETY_WORKSPACE_RESEARCH_LIBRARY_ENABLED === 'true'} originalsAvailable={process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED === 'true'} />
        ) : null}
        {env.ENABLE_AI_FEATURES && canUseAi && process.env.MKETY_WORKSPACE_BUILDER_ENABLED === 'true' ? (
          <WorkspaceBuilderPanel previewDomain={workspaceSandboxPreviewConfig()?.previewDomain} canExecute={process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED === 'true' && process.env.MKETY_WORKSPACE_SANDBOX_TASK_API_ENABLED === 'true' && process.env.MKETY_WORKSPACE_ORIGINAL_FILES_ENABLED === 'true'} canPublish={canPublishStaticSite && process.env.MKETY_WORKSPACE_BUILDER_PUBLISH_ENABLED === 'true'} key={access.project.id + ':' + access.session.user.id} tenantSlug={access.tenant.slug} projectSlug={access.project.slug} />
        ) : null}
        <AiStudioClient
          canCreateAgents={access.canManage && canUseAi}
          canPublishStaticSite={canPublishStaticSite}
          meteredChat={env.ENABLE_AI_FEATURES && canUseAi ? getWorkspaceMeteredChatOptions() : null}
          publishedUrl={safePublishedUrl}
          projectName={access.project.name}
          projectSlug={access.project.slug}
          tenantSlug={access.tenant.slug}
        />
      </div>
    </WorkspaceShell>
  );
}
