import { and, eq } from 'drizzle-orm';

import { createDrizzleEntitlementSource } from '@/features/entitlements/server/drizzle-source';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { createWorkspaceOriginalStorage } from '@/features/projects/server/workspace-original-storage';
import type { Database } from '@/shared/db';
import { projects, tenantMemberships } from '@/shared/db/schema';
import { MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES } from '@/shared/sandbox/contracts';

import type { WorkspaceSandboxAuthorizer } from '@/shared/sandbox/workspace-manager';

import type { WorkspaceSandboxTaskWorkerDependencies } from './workspace-sandbox-task-registration';

type Provider = Pick<WorkspaceSandboxTaskWorkerDependencies, 'adapter' | 'expectedPreviewOrigin'>;

/** Server-side composition: authorize the job's recorded identity, not a browser
 * session or a caller-provided provider credential. The provider is injected
 * only after its isolation and revocation contract is accepted.
 */
export function createWorkspaceSandboxWorkerDependencies(
  database: Database,
  provider: Provider,
): WorkspaceSandboxTaskWorkerDependencies {
  const storage = createWorkspaceOriginalStorage(database);
  return {
    ...provider,
    sourceReader: {
      async resolve(scope, artifactId, signal) {
        signal.throwIfAborted();
        if (scope.product !== 'ai-workspace') throw new Error('Sandbox source unavailable.');
        await storage.prepare(signal);
        signal.throwIfAborted();
        const artifact = await storage.content.resolve(scope, artifactId, signal);
        if (artifact.contentType !== 'application/zip' || artifact.byteLength > MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES) {
          throw new Error('Sandbox source unavailable.');
        }
        return artifact;
      },
      async read(artifact, maxBytes, signal) {
        if (artifact.revision.product !== 'ai-workspace' || artifact.contentType !== 'application/zip') {
          throw new Error('Sandbox source unavailable.');
        }
        return storage.content.read(artifact, Math.min(maxBytes, MAX_WORKSPACE_BUILDER_ARCHIVE_BYTES), signal);
      },
    },
    authorizer: createWorkspaceSandboxAuthorizer(database),
  };
}

/** Fresh database-scoped authorization for worker and isolated preview host. */
export function createWorkspaceSandboxAuthorizer(database: Database): WorkspaceSandboxAuthorizer {
  const entitlements = createDrizzleEntitlementSource(database);
  return {
    async assertCanExecute(scope, signal) {
      signal.throwIfAborted();
      if (scope.product !== 'ai-workspace' || process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED !== 'true') {
        throw new Error('Workspace execution unavailable.');
      }
      const [membership] = await database.select({ projectId: projects.id }).from(projects)
        .innerJoin(tenantMemberships, eq(tenantMemberships.tenantId, projects.tenantId))
        .where(and(eq(projects.id, scope.projectId), eq(projects.tenantId, scope.tenantId),
          eq(tenantMemberships.userId, scope.userId))).limit(1);
      signal.throwIfAborted();
      if (!membership || !(await hasEntitlement({
        tenantId: scope.tenantId, entitlement: 'workspace.ai', now: new Date(),
      }, entitlements))) throw new Error('Workspace execution unavailable.');
      signal.throwIfAborted();
    },
  };
}
