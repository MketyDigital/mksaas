import { timingSafeEqual } from 'node:crypto';

import { recoverSharedJobAccounting } from '@/features/ai-runtime/server/shared-job-admission';
import { recoverWorkspaceCapabilityAccounting } from '@/features/ai-runtime/server/workspace-capability-recovery';
import { recoverStudioCapabilityAccounting } from '@/features/product-contracts/server/studio-capability-recovery';
import { withRequestDatabase } from '@/shared/db/request';
import { env } from '@/shared/runtime/worker-bindings';

const headers = { 'Cache-Control': 'no-store' };
const batchSize = 20;
// Recovery uses the persisted lease deadline. These settings do not change
// a job's dispatch policy or allow the recovery pass to retry a job.
const leasePolicy = { maxAttempts: 2, leaseMs: 60_000, retryDelayMs: 1_000 };

export async function POST(request: Request) {
  const secret = env.MKETY_SHARED_JOB_RECOVERY_SECRET ?? process.env.MKETY_SHARED_JOB_RECOVERY_SECRET;
  const provided = request.headers.get('authorization');
  if (typeof secret !== 'string' || !secret || !provided) {
    return Response.json({ ok: false }, { status: 401, headers });
  }
  const expectedBytes = Buffer.from(`Bearer ${secret}`);
  const providedBytes = Buffer.from(provided);
  if (expectedBytes.length !== providedBytes.length || !timingSafeEqual(expectedBytes, providedBytes)) {
    return Response.json({ ok: false }, { status: 401, headers });
  }

  try {
    const counts = await recoverSharedJobAccounting(leasePolicy, batchSize);
    const workspace = await recoverWorkspaceCapabilityAccounting(batchSize);
    const studio = await withRequestDatabase((database) => recoverStudioCapabilityAccounting(database, batchSize));
    return Response.json({ ok: true, ...counts, ...workspace, ...studio }, { headers });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers });
  }
}
