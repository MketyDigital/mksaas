import { createStudioCpuProbeWorkerRegistration } from '@/features/ai-runtime/server/studio-cpu-probe-registration';
import { createStudioVideoWorkerRegistration } from '@/features/ai-runtime/server/studio-video-registration';
import { createWorkspaceSandboxTaskWorkerRegistration } from '@/features/projects/workspaces/ai/workspace-sandbox-task-registration';
import { db } from '@/shared/db/cloudflare';
import type { JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';

import { startSharedJobFunctions } from './start';

if (process.env.MKETY_SHARED_JOB_FUNCTIONS_ENABLED === 'true') {
  const handlers=new Map<string,JobHandlerRegistration>();
  const probe=createStudioCpuProbeWorkerRegistration(db);
  if(probe)handlers.set(...probe);
  const video=createStudioVideoWorkerRegistration(db);
  if(video)handlers.set(...video);
  const workspaceSandbox=createWorkspaceSandboxTaskWorkerRegistration(db);
  if(workspaceSandbox)handlers.set(...workspaceSandbox);
  startSharedJobFunctions(handlers);
}
