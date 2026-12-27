import { createStudioMeteredRenderRegistration } from '@/features/ai-runtime/server/studio-media-runtime';
import { withStudioMediaCancellation } from '@/features/ai-runtime/server/studio-media-cancellation';
import { createStudioSpeechJobRegistration } from '@/features/ai-runtime/server/studio-speech-jobs';
import { createStudioCpuProbeWorkerRegistration } from '@/features/ai-runtime/server/studio-cpu-probe-registration';
import { createStudioVideoWorkerRegistration } from '@/features/ai-runtime/server/studio-video-registration';
import { createWorkspaceSandboxTaskWorkerRegistration, type WorkspaceSandboxTaskWorkerDependencies } from '@/features/projects/workspaces/ai/workspace-sandbox-task-registration';
import { db } from '@/shared/db/cloudflare';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import type { WorkspaceSandboxRecoveryProvider } from '@/shared/sandbox/workspace-recovery';

import { startSharedJobFunctions } from './start';
import { configuredWorkspaceSandboxRuntime } from './workspace-sandbox-runtime';

/** Deployment composition accepts only reviewed server-side dependencies.
 * Default native startup requires separate accepted configuration and scoped identities.
 */
export function registerConfiguredSharedJobs(workspace?: {
  dependencies?: WorkspaceSandboxTaskWorkerDependencies;
  recoveryProviders: readonly WorkspaceSandboxRecoveryProvider[];
}) {
  if (process.env.MKETY_SHARED_JOB_FUNCTIONS_ENABLED !== 'true') return;
  workspace ??= configuredWorkspaceSandboxRuntime(db);
  if (workspace?.dependencies && !workspace.recoveryProviders.some((provider) =>
    provider === workspace.dependencies?.adapter)) throw new Error('Workspace sandbox recovery adapter missing.');
  const handlers=new Map<string,JobHandlerRegistration>();
  const probe=createStudioCpuProbeWorkerRegistration(db);
  if(probe)handlers.set(probe[0], withStudioMediaCancellation(db, probe[1]));
  const render=createStudioMeteredRenderRegistration(db);
  if(render)handlers.set(render[0], withStudioMediaCancellation(db, render[1]));
  const speech=createStudioSpeechJobRegistration(db);
  if(speech)handlers.set(...speech);
  const video=createStudioVideoWorkerRegistration(db);
  if(video)handlers.set(video[0], withStudioMediaCancellation(db, video[1]));
  const workspaceSandbox=createWorkspaceSandboxTaskWorkerRegistration(db, workspace?.dependencies);
  if(workspaceSandbox)handlers.set(...workspaceSandbox);
  startSharedJobFunctions(handlers, undefined, workspace?.recoveryProviders);
}
