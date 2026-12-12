'use server';

import { and, eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';

import { requireEntitlement } from '@/features/entitlements/server/authorization';
import { requireProjectAccess } from '@/features/projects/server/access';
import { withRequestDatabase } from '@/shared/db/request';
import { agents } from '@/shared/db/schema';

function slugify(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
}

export async function createAiStudioAgentDraft(formData: FormData) {
  const tenantSlug = String(formData.get('tenantSlug') ?? '');
  const projectSlug = String(formData.get('projectSlug') ?? '');
  const access = await requireProjectAccess({ tenantSlug, projectSlug });
  if (access.status !== 'ok') throw new Error(access.reason);
  if (!access.canManage) throw new Error('A project manager must create agent drafts.');
  await requireEntitlement({ tenantId: access.tenant.id, entitlement: 'workspace.ai' });

  const name = String(formData.get('name') ?? '').trim();
  const instructions = String(formData.get('instructions') ?? '').trim();
  const slug = slugify(name);
  if (!name || name.length > 160 || !slug) throw new Error('Agent name must be between 1 and 160 characters.');
  if (instructions.length > 4_000) throw new Error('Agent instructions must be no more than 4,000 characters.');

  await withRequestDatabase(async (db) => {
    const existing = await db.query.agents.findFirst({
      where: and(eq(agents.projectId, access.project.id), eq(agents.slug, slug)),
      columns: { id: true },
    });
    if (existing) throw new Error('An agent with this name already exists in the project.');
    await db.insert(agents).values({
      tenantId: access.tenant.id,
      projectId: access.project.id,
      name,
      slug,
      instructions: instructions || null,
      provider: 'platform',
      status: 'draft',
    });
  });

  redirect(`/app/${access.tenant.slug}/projects/${access.project.slug}/ai`);
}
