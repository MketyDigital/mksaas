import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';

import { createProductContractService } from '@/features/product-contracts/server/service';
import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { createStudioWorkAuthorizer } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { productContracts, productContractUsage, productEngagements } from '@/shared/db/schema';
import type { StudioIndexerBlobSource } from '@/shared/infrastructure/studio-indexer-blob-source';
import { STUDIO_MULTIPART_ANALYSIS_BYTES, type StudioAnalysisSource, studioAnalysisSourceSchema, studioManagedAnalysisEnabled } from '@/shared/media/studio-analysis-limits';
import { createStudioVideoAnalysisExplainer } from '@/shared/media/studio-video-analysis-explainer';
import { createStudioVideoAnalysisService } from '@/shared/media/studio-video-analysis-service';
import { indexCacheKey } from '@/shared/media/video-index-lifecycle';
import type { VideoIndexScope } from '@/shared/media/video-index-lifecycle';
import { createVideoIndexStore } from '@/shared/media/video-index-store';
import { managedVideoUrl } from '@/shared/media/video-indexer-transport';

import { createStudioAnalysisSourceRuntime } from './studio-analysis-source-runtime';
import { createStudioCapabilityRuntime } from './studio-capability-runtime';
import { createStudioIndexCommercialBridge } from './studio-index-commercial';
import type { StudioIndexCommercialPolicy } from './studio-index-commercial';
import { createStudioLanguageRegistry } from './studio-language-registry';
import { createStudioPrivateMedia } from './studio-private-media';
import { createStudioVideoIndexAdvancer } from './studio-video-index-advance';
import { createStudioVideoIndexerRuntime } from './studio-video-indexer-runtime';

/** Server-only analysis composition. No default provider config or price
 * policy. Terminal evidence remains private until metered usage is settled. */
export function createStudioVideoAnalysisRuntime(input: {
  database: Database;
  request: NextRequest;
  indexerConfig: unknown;
  admitProbe: Parameters<typeof createStudioAnalysisSourceRuntime>[0]['admitProbe'];
  policy: StudioIndexCommercialPolicy;
  fetcher?: typeof fetch;
  managedSource?: {
    storage: StudioIndexerBlobSource['storage'];
    inspect(input: StudioAnalysisSource & Pick<VideoIndexScope, 'tenantId' | 'projectId' | 'contractId'>,
      signal: AbortSignal): Promise<{ state: 'ready'; proof: StudioIndexerBlobSource } |
        { state: 'pending' | 'reconciliation-required' | 'unavailable' }>;
  };
}) {
  const enabled = () => process.env.MKETY_STUDIO_VIDEO_ANALYSIS_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_CAPABILITIES_ENABLED === 'true' &&
    process.env.MKETY_STUDIO_AUTH_ENABLED === 'true';
  if (!enabled()) return null;
  const { database, request } = input;
  const authorizeWork = createStudioWorkAuthorizer({ database, request });
  const rights = createStudioArtifactRightsService(database);
  async function authorize(candidate: VideoIndexScope, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!enabled() || candidate.product !== 'studio') throw new Error('Studio analysis unavailable.');
    const [row] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
      .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
      .where(and(eq(productContracts.id, candidate.contractId), eq(productEngagements.tenantId, candidate.tenantId),
        eq(productEngagements.productKey, 'studio'))).limit(1);
    if (!row) throw new Error('Studio analysis agreement unavailable.');
    const rateVersion = productTerms.parse(row.contract.terms).rateVersion;
    const scope = { product: 'studio' as const, tenantId: candidate.tenantId, projectId: candidate.projectId };
    await authorizeWork({ contract: { productKey: 'studio', tenantId: candidate.tenantId, engagementId: row.engagementId },
      contractId: candidate.contractId, scope, capability: 'video-analysis', rateVersion, artifactIds: [candidate.artifactId] });
    const grant = await rights.resolveUse({ scope, contractId: candidate.contractId, artifactId: candidate.artifactId,
      capability: 'video-analysis', termsSha256: row.contract.termsSha256 });
    if (!grant || grant.revisionId !== candidate.revisionId || grant.sha256 !== candidate.sourceSha256 ||
        grant.rightsDecisionId !== candidate.rightsDecisionId ||
        grant.contentType !== (candidate.preset === 'standard-audio' ? 'audio/wav' : 'video/mp4')) {
      throw new Error('Studio analysis source changed.');
    }
    signal.throwIfAborted();
    return { engagementId: row.engagementId, rateVersion, grant, termsSha256: row.contract.termsSha256 };
  }
  async function inspectManagedSource(scope: Pick<VideoIndexScope, 'tenantId' | 'projectId' | 'contractId'>,
    source: StudioAnalysisSource, signal: AbortSignal) {
    const managed = input.managedSource;
    if (!managed || !studioManagedAnalysisEnabled() || source.contentType !== 'video/mp4') {
      throw new Error('Managed Studio analysis unavailable.');
    }
    const result = await managed.inspect({ ...source, tenantId: scope.tenantId, projectId: scope.projectId,
      contractId: scope.contractId }, signal);
    signal.throwIfAborted();
    if (result.state === 'unavailable') throw new Error('Managed Studio analysis unavailable.');
    if (result.state !== 'ready') return result;
    const { proof } = result;
    if (proof.byteLength !== source.byteLength) throw new Error('Managed Studio analysis unavailable.');
    managedVideoUrl(managed.storage, proof, { ...scope, product: 'studio', artifactId: source.artifactId,
      revisionId: source.revisionId, sourceSha256: source.sha256, preset: 'standard-video' });
    return result;
  }
  async function readAuthorizedManagedSource(scope: VideoIndexScope, approval: Awaited<ReturnType<typeof authorize>>,
    signal: AbortSignal) {
    const { grant, termsSha256 } = approval;
    const source = studioAnalysisSourceSchema.parse({ ...grant, termsSha256 });
    const result = await inspectManagedSource(scope, source, signal);
    if (result.state !== 'ready') throw new Error('Managed Studio analysis unavailable.');
    const { proof } = result;
    const current = await authorize(scope, signal);
    if (current.termsSha256 !== termsSha256 || current.grant.byteLength !== proof.byteLength) {
      throw new Error('Studio analysis source changed.');
    }
    return proof;
  }
  const transport = createStudioVideoIndexerRuntime(input.indexerConfig, {
    fetcher: input.fetcher,
    managedSourceStorage: input.managedSource?.storage,
    async readSource(scope, signal) {
      const approval = await authorize(scope, signal);
      const { grant } = approval;
      if (grant.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES) {
        return readAuthorizedManagedSource(scope, approval, signal);
      }
      const media = createStudioPrivateMedia(database, input.fetcher);
      const artifact = await media.content.resolve({ product: 'studio', tenantId: scope.tenantId, projectId: scope.projectId },
        scope.artifactId, signal);
      if (artifact.revision.revisionId !== scope.revisionId || artifact.sha256 !== scope.sourceSha256 ||
          artifact.byteLength !== grant.byteLength ||
          (artifact.contentType !== 'video/mp4' && artifact.contentType !== 'audio/wav')) throw new Error('Studio index source unavailable.');
      if (artifact.byteLength > 24_000_000) {
        if (process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED !== 'true' || artifact.contentType !== 'video/mp4') {
          throw new Error('Large Studio analysis unavailable.');
        }
        const stream = await media.content.openLargeStudioStream(artifact, signal);
        try { await authorize(scope, signal); }
        catch (error) { await stream.cancel().catch(() => {}); throw error; }
        return { stream, byteLength: artifact.byteLength, sha256: artifact.sha256, contentType: 'video/mp4' as const };
      }
      const bytes = new Uint8Array(await media.content.read(artifact, 24_000_000, signal));
      await authorize(scope, signal);
      return { bytes, contentType: artifact.contentType };
    },
  });
  if (!transport) return null;
  const bridge = createStudioIndexCommercialBridge({
    ...input.policy, authorize, ledger: createProductContractService(database), submit: transport.submit,
    async readHold(contractId, requestKey) {
      const [row] = await database.select().from(productContractUsage)
        .where(and(eq(productContractUsage.contractId, contractId), eq(productContractUsage.requestKey, requestKey))).limit(1);
      return row ?? null;
    },
  });
  const advance = createStudioVideoIndexAdvancer({
    database, transport: {
      async poll(scope, providerId, signal) {
        const result = await transport.poll(scope, providerId, signal);
        if (result.state === 'pending') return result;
        if (!await bridge.settleTerminal(scope, await indexCacheKey(scope), providerId, result.state, signal)) {
          return { state: 'pending' as const };
        }
        return result;
      },
    },
    authorize: async (scope, signal) => { await authorize(scope, signal); },
    async requireDispatchReady(scope, signal) {
      const approval = await authorize(scope, signal);
      if (approval.grant.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES) {
        await readAuthorizedManagedSource(scope, approval, signal);
      }
    },
    reserveAndSubmit: bridge.reserveAndSubmit,
  });
  const language = createStudioLanguageRegistry(database);
  const runtime = createStudioCapabilityRuntime({ database, request, selectRoute: language.selectRoute });
  const service = createStudioVideoAnalysisService({
    resolveSource: createStudioAnalysisSourceRuntime({ database, request, admitProbe: input.admitProbe,
      requireManagedSource: input.managedSource ? async (scope, source, signal) => {
        const result = await inspectManagedSource(scope, source, signal);
        if (result.state === 'ready') return undefined;
        return result.state === 'pending' ? 'pending' : 'failed';
      } : undefined,
    }),
    async advance(scope, signal) {
      await authorize(scope, signal);
      const key = await indexCacheKey(scope);
      const cached = await (await createVideoIndexStore(database, scope)).read(key);
      if (cached?.state === 'completed' || cached?.state === 'failed') {
        if (!cached.providerId || !await bridge.settleTerminal(scope, key, cached.providerId, cached.state, signal)) {
          return { state: 'reconcile' as const };
        }
      }
      const result = await advance(scope, signal);
      // Recheck even after the lifecycle read to cover concurrent terminal transitions.
      if (result.state === 'completed' || result.state === 'failed') {
        const terminal = await (await createVideoIndexStore(database, scope)).read(key);
        if (!terminal?.providerId || terminal.state !== result.state ||
            !await bridge.settleTerminal(scope, key, terminal.providerId, terminal.state, signal)) {
          return { state: 'reconcile' as const };
        }
      }
      await authorize(scope, signal);
      return result;
    },
    async explain(command, signal) {
      const approval = await authorize(command.scope, signal);
      const explain = createStudioVideoAnalysisExplainer({ runtime, engagementId: approval.engagementId });
      const answer = await explain(command, signal);
      await authorize(command.scope, signal);
      return answer;
    },
  });
  return service;
}
