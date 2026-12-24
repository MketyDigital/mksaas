import type { Database } from '@/shared/db';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import { type CpuSandboxAdapter, type SandboxScope } from '@/shared/sandbox/contracts';
import {
  createWorkspaceSandboxManager,
  type WorkspaceSandboxAuthorizer,
  type WorkspaceSandboxSourceReader,
} from '@/shared/sandbox/workspace-manager';
import type { WorkspaceSandboxRecoveryProvider } from '@/shared/sandbox/workspace-recovery';

import {
  loadWorkspaceSandboxTaskPlan,
  persistWorkspaceSandboxTaskResult,
} from './workspace-sandbox-task-plan-store';

import {
  recordWorkspaceSandboxDispatch,
  revokeWorkspaceSandboxDispatch,
  WorkspaceSandboxUserBusyError,
} from './workspace-sandbox-recovery-store';

const route = 'ai-workspace:workspace-sandbox-task-v1';
const enabled = () => process.env.MKETY_WORKSPACE_SANDBOX_TASK_ENABLED === 'true';

export interface WorkspaceSandboxTaskWorkerDependencies {
  adapter: CpuSandboxAdapter & WorkspaceSandboxRecoveryProvider;
  sourceReader: WorkspaceSandboxSourceReader;
  authorizer: WorkspaceSandboxAuthorizer;
  expectedPreviewOrigin: string;
}

/** One-shot jobs are disabled unless isolation and trusted data boundaries are injected. */
export function createWorkspaceSandboxTaskWorkerRegistration(
  database: Database,
  dependencies?: WorkspaceSandboxTaskWorkerDependencies,
): readonly [string, JobHandlerRegistration] | null {
  if (!enabled()) return null;
  if (!dependencies || typeof dependencies.adapter?.revoke !== 'function') {
    throw new Error('Workspace sandbox task dependencies are unavailable.');
  }
  const manager = createWorkspaceSandboxManager({ enabled: true, ...dependencies });

  const handler: JobHandlerRegistration = async (job, signal, inputs) => {
    if (job.product !== 'ai-workspace' || job.operation !== 'workspace-sandbox-task-v1') {
      return 'not-dispatched';
    }
    let prepared;
    try {
      prepared = await loadWorkspaceSandboxTaskPlan(database, job.id, job.tenantId, job.projectId);
    } catch {
      return 'unknown';
    }
    if (!prepared) return 'not-dispatched';
    const source = inputs.get('source');
    if (!source || source.revision.product !== 'ai-workspace' ||
        source.revision.tenantId !== job.tenantId || source.revision.projectId !== job.projectId ||
        source.storage !== prepared.plan.source.storage || source.byteLength !== prepared.plan.source.byteLength ||
        source.contentType !== prepared.plan.source.contentType ||
        source.revision.artifactId !== prepared.plan.source.revision.artifactId ||
        source.revision.revisionId !== prepared.plan.source.revision.revisionId ||
        source.sha256 !== prepared.plan.source.sha256) {
      return 'not-dispatched';
    }

    const dispatch = { jobId: job.id, tenantId: job.tenantId, projectId: job.projectId, leaseToken: job.state.token };
    let sessionId: string | undefined;
    let providerCreateStarted = false;
    let outcome: 'completed' | 'failed' | 'not-dispatched' | 'unknown' = 'unknown';
    let cleanupFailed = false;
    try {
      signal.throwIfAborted();
      const opened = await manager.open({
        scope: prepared.plan.scope as SandboxScope,
        source: prepared.plan.source,
        limits: prepared.plan.limits,
        sandboxId: job.id,
      }, signal, async () => {
        providerCreateStarted = true;
        await recordWorkspaceSandboxDispatch(database, dispatch, dependencies.adapter);
        sessionId = job.id;
      });
      sessionId = opened.sessionId;
      signal.throwIfAborted();
      const startedAt = Date.now();
      const result = await manager.execute(
        prepared.plan.scope as SandboxScope, opened.sessionId, prepared.plan.task, signal,
      );
      await persistWorkspaceSandboxTaskResult(database, {
        jobId: job.id,
        leaseToken: job.state.token,
        requestSha256: prepared.requestSha256,
        planSha256: prepared.planSha256,
        result: { ...result, runtimeMs: Math.max(0, Date.now() - startedAt) },
      });
      outcome = result.status === 'succeeded' ? 'completed' : 'failed';
    } catch (error) {
      if (error instanceof WorkspaceSandboxUserBusyError) providerCreateStarted = false;
      outcome = providerCreateStarted ? 'unknown' : 'not-dispatched';
    } finally {
      if (sessionId) {
        try {
          await manager.close(prepared.plan.scope as SandboxScope, sessionId);
        } catch {
          cleanupFailed = true;
        }
      }
      if (providerCreateStarted) {
        try {
          await revokeWorkspaceSandboxDispatch(database, dispatch, dependencies.adapter, AbortSignal.timeout(20_000));
        } catch {
          cleanupFailed = true;
        }
      }
      try {
        await manager.reapExpired();
      } catch {
        cleanupFailed = true;
      }
    }
    return cleanupFailed ? 'unknown' : outcome;
  };
  return [route, handler];
}
