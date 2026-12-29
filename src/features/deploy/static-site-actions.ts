'use server';

import { and, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';

import { createWorkspaceBuilderStore } from '@/features/projects/server/workspace-builder-store';
import { createBuilderStaticArtifact } from '@/features/projects/workspaces/ai/builder-static-artifact';
import { requireProjectAccess } from '@/features/projects/server/access';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { withRequestDatabase } from '@/shared/db/request';
import { deployApplications, deployEnvironments, deployments } from '@/shared/db/schema';

import { CloudflarePagesApiTransport } from './server/providers/cloudflare-pages';
import { parseStaticSiteArtifact } from './server/providers/static-site-artifact';

function slugify(value: string, max = 30) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

function getPagesProvider() {
  const accountId = process.env.MKETY_DEPLOY_CLOUDFLARE_ACCOUNT_ID ?? '';
  const apiToken =
    process.env.MKETY_DEPLOY_CLOUDFLARE_PAGES_API_TOKEN ?? process.env.MKETY_DEPLOY_CLOUDFLARE_API_TOKEN ?? '';
  return new CloudflarePagesApiTransport({ accountId, apiToken });
}

export async function publishStaticSite(formData: FormData) {
  const tenantSlug = String(formData.get('tenantSlug') || '');
  const projectSlug = String(formData.get('projectSlug') || '');
  const access = await requireProjectAccess({ tenantSlug, projectSlug });
  if (access.status !== 'ok') throw new Error(access.reason);
  if (!access.canManage) throw new Error('A workspace manager must publish this site.');
  if (!(await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.deploy' }))) {
    throw new Error('Deploy Workspace access is not enabled for this workspace.');
  }

  const revisionId = formData.get('builderRevisionId');
  const revisionDigest = formData.get('builderRevisionDigest');
  let releaseRef = 'ai-studio-static-site';
  let artifact: ReturnType<typeof parseStaticSiteArtifact>;
  if (revisionId !== null || revisionDigest !== null) {
    if (process.env.MKETY_WORKSPACE_BUILDER_ENABLED !== 'true' ||
        process.env.MKETY_WORKSPACE_BUILDER_PUBLISH_ENABLED !== 'true' ||
        !await hasEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' }) ||
        typeof revisionId !== 'string' || typeof revisionDigest !== 'string') throw new Error('Builder publishing unavailable.');
    const revision = await withRequestDatabase((db) => createWorkspaceBuilderStore(db, {
      tenantId: access.tenant.id, projectId: access.project.id, userId: access.session.user.id,
    }).read(revisionId));
    if (!revision || revision.sha256 !== revisionDigest) throw new Error('Builder revision unavailable.');
    artifact = parseStaticSiteArtifact(await createBuilderStaticArtifact(revision.manifest, revisionDigest));
    releaseRef = 'builder:' + revision.sha256;
  } else {
  const rawArtifact = formData.get('artifactJson');
  if (typeof rawArtifact !== 'string' || new TextEncoder().encode(rawArtifact).byteLength > 1_050_000) {
    throw new Error('Static site artifact is missing or too large.');
  }
  try {
    artifact = parseStaticSiteArtifact(JSON.parse(rawArtifact));
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : 'Static site artifact is invalid.');
  }

  }

  const identity = access.project.id.replaceAll('-', '').slice(0, 8);
  const projectName = `mkety-${slugify(access.tenant.slug, 20)}-${slugify(access.project.slug, 20)}-${identity}`;
  const provider = getPagesProvider();
  const record = await withRequestDatabase(async (db) => {
    let application = await db.query.deployApplications.findFirst({
      where: and(eq(deployApplications.projectId, access.project.id), eq(deployApplications.slug, 'ai-studio-site')),
    });
    if (!application) {
      [application] = await db
        .insert(deployApplications)
        .values({
          tenantId: access.tenant.id,
          projectId: access.project.id,
          name: 'AI Studio site',
          slug: 'ai-studio-site',
          kind: 'web',
          createdByUserId: access.session.user.id,
        })
        .returning();
    }
    if (!application) throw new Error('Deploy application could not be created.');
    let environment = await db.query.deployEnvironments.findFirst({
      where: and(eq(deployEnvironments.applicationId, application.id), eq(deployEnvironments.slug, 'production')),
    });
    if (!environment) {
      [environment] = await db
        .insert(deployEnvironments)
        .values({
          tenantId: access.tenant.id,
          projectId: access.project.id,
          applicationId: application.id,
          name: 'Production',
          slug: 'production',
          kind: 'production',
          protected: true,
          createdByUserId: access.session.user.id,
        })
        .returning();
    }
    if (!environment) throw new Error('Production Deploy environment could not be created.');
    const [deployment] = await db
      .insert(deployments)
      .values({
        tenantId: access.tenant.id,
        projectId: access.project.id,
        applicationId: application.id,
        environmentId: environment.id,
        status: 'queued',
        releaseRef,
        provider: 'cloudflare-pages',
        createdByUserId: access.session.user.id,
      })
      .returning({ id: deployments.id });
    if (!deployment) throw new Error('Static deployment record could not be created.');
    const [running] = await db
      .update(deployments)
      .set({ status: 'running', startedAt: new Date() })
      .where(and(eq(deployments.id, deployment.id), eq(deployments.status, 'queued')))
      .returning({ id: deployments.id });
    if (!running) throw new Error('Static deployment could not enter the running state.');
    return { id: deployment.id, applicationId: application.id, environmentId: environment.id };
  });

  try {
    const result = await provider.deploy({
      projectName,
      artifact,
      releaseRef,
    });
    await withRequestDatabase(async (db) => {
      await db
        .update(deployments)
        .set({
          status: 'completed',
          providerDeploymentRef: result.url,
          completedAt: new Date(),
        })
        .where(and(eq(deployments.id, record.id), eq(deployments.status, 'running')));
    });
    redirect(
      `/app/${access.tenant.slug}/projects/${access.project.slug}/ai/studio?published=${encodeURIComponent(result.url)}`,
    );
  } catch (error) {
    if (error && typeof error === 'object' && 'digest' in error) throw error;
    await withRequestDatabase(async (db) => {
      await db
        .update(deployments)
        .set({ status: 'failed', completedAt: new Date() })
        .where(and(eq(deployments.id, record.id), eq(deployments.status, 'running')));
    });
    throw error;
  }
}
