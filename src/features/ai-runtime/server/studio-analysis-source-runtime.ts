import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productEngagements } from '@/shared/db/schema';

import { enqueueStudioCpuProbe, readStudioCpuProbeResult } from './studio-cpu-probe-plan-store';
import { createStudioVideoAnalysisSourceResolver } from './studio-video-analysis-source';

const id = z.uuid();
const command = z.strictObject({ tenantId: id, projectId: id, contractId: id, artifactId: id });
type Command = z.infer<typeof command>;

/** Internal composition only. No Indexer dispatch or public endpoint.
 * The caller must explicitly admit bounded CPU inspection before enqueue.
 */
export function createStudioAnalysisSourceRuntime(input: {
  database: Database;
  request: NextRequest;
  admitProbe(plan: { tenantId: string; projectId: string; contractId: string; artifactId: string }, signal: AbortSignal): Promise<void>;
  requireManagedSource?: Parameters<typeof createStudioVideoAnalysisSourceResolver>[0]['requireManagedSource'];
}) {
  const { database } = input;
  const authorizeWork = createStudioWorkAuthorizer({ database, request: input.request });
  const rights = createStudioArtifactRightsService(database);
  return async (raw: unknown, signal: AbortSignal) => {
    const request = command.parse(raw);
    const { tenantId, projectId, contractId, artifactId } = request;
    const scope = { product: 'studio' as const, tenantId, projectId };
    async function authorize(candidate: Command, stop: AbortSignal) {
      stop.throwIfAborted();
      if (candidate.tenantId !== tenantId || candidate.projectId !== projectId ||
          candidate.contractId !== contractId || candidate.artifactId !== artifactId) {
        throw new Error('Studio analysis scope unavailable.');
      }
      const [row] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
        .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
        .where(and(eq(productContracts.id, contractId), eq(productEngagements.tenantId, tenantId),
          eq(productEngagements.productKey, 'studio'))).limit(1);
      if (!row) throw new Error('Studio analysis agreement unavailable.');
      await authorizeWork({ contract: { productKey: 'studio', tenantId, engagementId: row.engagementId },
        contractId, scope, capability: 'video-analysis', rateVersion: productTerms.parse(row.contract.terms).rateVersion,
        artifactIds: [artifactId] });
      stop.throwIfAborted();
      return row.contract.termsSha256;
    }
    const resolve = createStudioVideoAnalysisSourceResolver({
      version: 'video-index-v1',
      requireManagedSource: input.requireManagedSource,
      authorize: async (candidate, stop) => { await authorize(candidate, stop); },
      resolveApprovedSource: async (candidate, stop) => {
        const termsSha256 = await authorize(candidate, stop);
        const source = await rights.resolveUse({ scope, artifactId, contractId, capability: 'video-analysis', termsSha256 });
        stop.throwIfAborted();
        return source ? { ...source, termsSha256 } : null;
      },
      ensureCpuProbe: async (source, stop) => {
        await authorize(request, stop);
        await input.admitProbe(request, stop);
        stop.throwIfAborted();
        return enqueueStudioCpuProbe(database, { tenantId, projectId, contractId, source }, async (plan) => {
          const termsSha256 = await authorize(request, stop);
          const current = await rights.resolveUse({ scope, artifactId, contractId, capability: 'video-analysis', termsSha256 });
          if (!current || termsSha256 !== plan.source.termsSha256 ||
              current.revisionId !== plan.source.revisionId || current.sha256 !== plan.source.sha256 ||
              current.rightsDecisionId !== plan.source.rightsDecisionId || current.byteLength !== plan.source.byteLength ||
              current.contentType !== plan.source.contentType) throw new Error('Studio analysis source changed.');
          stop.throwIfAborted();
        });
      },
      readCpuProbeResult: async (jobId, candidate, stop) => {
        await authorize(candidate, stop);
        return readStudioCpuProbeResult(database, { jobId, tenantId, projectId, contractId });
      },
    });
    return resolve(request, signal);
  };
}
