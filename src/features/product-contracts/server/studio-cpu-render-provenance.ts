import { createHash } from 'node:crypto';

/** The render worker, ledger and rights review must agree on this identity. */
export function studioCpuRenderOutputIdentity(input: {
  tenantId: string; projectId: string; contractId: string; jobId: string;
}) {
  const digest = createHash('sha256').update(JSON.stringify([
    input.tenantId, input.projectId, input.contractId, 'studio-render-' + input.jobId,
  ])).digest('hex');
  return {
    requestKey: 'capability:' + digest,
    artifactKey: 'studio-output:' + input.contractId + ':' + digest,
  };
}
