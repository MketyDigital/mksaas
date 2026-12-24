import { createStudioCpuProbeWorkerRegistration } from '@/features/ai-runtime/server/studio-cpu-probe-registration';
import { createStudioVideoWorkerRegistration } from '@/features/ai-runtime/server/studio-video-registration';
import { createWorkspaceSandboxTaskWorkerRegistration, type WorkspaceSandboxTaskWorkerDependencies } from '@/features/projects/workspaces/ai/workspace-sandbox-task-registration';
import { db } from '@/shared/db/cloudflare';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import type { WorkspaceSandboxRecoveryProvider } from '@/shared/sandbox/workspace-recovery';

import { startSharedJobFunctions } from './start';

/** Deployment composition accepts only reviewed server-side dependencies.
 * The default entrypoint supplies none and cannot enable native execution.
 */
export function registerConfiguredSharedJobs(workspace?: {
  dependencies?: WorkspaceSandboxTaskWorkerDependencies;
  recoveryProviders: readonly WorkspaceSandboxRecoveryProvider[];
}) {
  if (process.env.MKETY_SHARED_JOB_FUNCTIONS_ENABLED !== 'true') return;
  if (workspace?.dependencies && !workspace.recoveryProviders.some((provider) =>
    provider === workspace.dependencies?.adapter)) throw new Error('Workspace sandbox recovery adapter missing.');
  const handlers=new Map<string,JobHandlerRegistration>();
  const probe=createStudioCpuProbeWorkerRegistration(db);
  if(probe)handlers.set(...probe);
  const video=createStudioVideoWorkerRegistration(db);
  if(video)handlers.set(...video);
  const workspaceSandbox=createWorkspaceSandboxTaskWorkerRegistration(db, workspace?.dependencies);
  if(workspaceSandbox)handlers.set(...workspaceSandbox);
  startSharedJobFunctions(handlers, undefined, workspace?.recoveryProviders);
}
