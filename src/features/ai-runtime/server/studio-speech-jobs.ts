import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { calculateCapabilityCharge, normalizeCapabilityPrice, normalizeCapabilityReceipt } from '@/features/product-contracts/server/capability-accounting';
import { createProductContractService } from '@/features/product-contracts/server/service';
import { studioCapabilityRequestKey, studioGeneratedOutputKey } from '@/features/product-contracts/server/studio-capability-keys';
import { createStudioArtifactRightsService } from '@/features/product-contracts/server/studio-artifact-rights';
import { createStudioWorkAuthorizer, type StudioWorkAuthorization } from '@/features/product-contracts/server/studio-work-authorization';
import { productTerms, studioContractRole } from '@/features/product-contracts/server/terms';
import type { Database } from '@/shared/db';
import { externalIdentities, privateArtifactRevisions, productContracts, productContractUsage, productEngagements, sharedJobs, studioMediaJobs, tenantMemberships } from '@/shared/db/schema';
import type { JobHandler, JobHandlerRegistration } from '@/shared/infrastructure/job-consumer';
import { type JobInputs, jobInputsDigest } from '@/shared/infrastructure/job-inputs';
import { createPostgresJobDelivery } from '@/shared/infrastructure/postgres-job-delivery';

import { executeScopedCapability } from '../providers/capability-runtime';
import type { SharedCapabilityAdapter } from '../providers/capability-contracts';
import { createStudioCapabilityAdmission } from './studio-capability-admission';
import { createStudioPrivateMedia } from './studio-private-media';
import { createStudioSpeechRegistry } from './studio-speech-registry';

const id = z.uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const base = { tenantId: id, projectId: id, contractId: id, operationKey: id };
const command = z.discriminatedUnion('capability', [
  z.strictObject({ ...base, capability: z.literal('speech-synthesis'), text: z.string().trim().min(1).max(2000),
    voice: z.string().regex(/^en-US-[A-Za-z]+Neural$/), format: z.enum(['wav', 'mp3']) }),
  z.strictObject({ ...base, capability: z.literal('transcription'), artifactId: id }),
]);
const planSchema = z.strictObject({ command, requestedBy: id, engagementId: id, termsSha256: digest,
  rateVersion: z.string().min(1).max(80), source: z.strictObject({ revisionId: id, sha256: digest,
    rightsDecisionId: id }).nullable() });
const lookup = z.strictObject({ tenantId: id, projectId: id, contractId: id, jobId: id });
const resultSchema = z.discriminatedUnion('capability', [
  z.strictObject({ capability: z.literal('speech-synthesis'), artifactId: id }),
  z.strictObject({ capability: z.literal('transcription'), text: z.string().max(100_000),
    segments: z.array(z.strictObject({ startMs: z.number().int().nonnegative(), endMs: z.number().int().nonnegative(),
      text: z.string().max(10_000) })).max(10_000) }),
]);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const route = 'studio:studio-speech-v1';
const enabled = () => process.env.MKETY_STUDIO_SPEECH_ENABLED === 'true' &&
  process.env.MKETY_STUDIO_CAPABILITIES_ENABLED === 'true';
function workRequest(input: z.infer<typeof command>, operationKey: string) {
  const scope = { product: 'studio' as const, tenantId: input.tenantId, projectId: input.projectId, idempotencyKey: operationKey };
  return input.capability === 'speech-synthesis'
    ? { capability: input.capability, scope, text: input.text, voice: input.voice, locale: 'en-US', format: input.format }
    : { capability: input.capability, scope, artifactId: input.artifactId, locale: 'en-US' };
}
export async function prepareStudioSpeechJob(raw: unknown) {
  const plan = planSchema.parse(raw);
  const { command: c, source } = plan;
  if ((c.capability === 'transcription') !== Boolean(source)) throw new Error('Speech source mismatch.');
  const inputs: JobInputs = { version: 1, artifacts: c.capability === 'transcription' && source
    ? [{ role: 'source', artifactId: c.artifactId, revisionId: source.revisionId, sha256: source.sha256 }] : [] };
  return { plan, inputs, planSha256: hash(plan), admission: {
    scope: { product: 'studio' as const, tenantId: c.tenantId, projectId: c.projectId },
    operation: 'studio-speech-v1', idempotencyKey: 'speech-' + hash([c.contractId, plan.requestedBy, c.operationKey]),
    requestSha256: await jobInputsDigest(inputs),
  } };
}
async function load(database: Pick<Database, 'select'>, input: z.infer<typeof lookup>) {
  const [row] = await database.select({ stored: studioMediaJobs, job: sharedJobs }).from(studioMediaJobs)
    .innerJoin(sharedJobs, eq(sharedJobs.id, studioMediaJobs.jobId))
    .where(and(eq(sharedJobs.id, input.jobId), eq(sharedJobs.tenantId, input.tenantId),
      eq(sharedJobs.projectId, input.projectId), eq(sharedJobs.product, 'studio'),
      eq(sharedJobs.operation, 'studio-speech-v1'), eq(studioMediaJobs.kind, 'speech'),
      eq(studioMediaJobs.contractId, input.contractId))).limit(1);
  if (!row) return null;
  const prepared = await prepareStudioSpeechJob(row.stored.plan);
  const c = prepared.plan.command;
  if (c.tenantId !== input.tenantId || c.projectId !== input.projectId || c.contractId !== input.contractId ||
    row.stored.planSha256 !== prepared.planSha256 || row.job.requestSha256 !== prepared.admission.requestSha256 ||
    row.job.idempotencyKey !== prepared.admission.idempotencyKey) throw new Error('Speech job integrity mismatch.');
  return { ...row, ...prepared };
}

/** Customer commands create durable work only after current session, agreement,
 * rights and approved speech route validation. Status never exposes provider data. */
export function createStudioSpeechJobs(database: Database, request: NextRequest) {
  const authorize = createStudioWorkAuthorizer({ database, request });
  const rights = createStudioArtifactRightsService(database);
  async function authorizePlan(plan: z.infer<typeof planSchema>) {
    const c = plan.command;
    await authorize({ contract: { productKey: 'studio', tenantId: c.tenantId, engagementId: plan.engagementId },
      contractId: c.contractId, scope: { product: 'studio', tenantId: c.tenantId, projectId: c.projectId },
      capability: c.capability, rateVersion: plan.rateVersion, artifactIds: c.capability === 'transcription' ? [c.artifactId] : [] });
    const [contract] = await database.select().from(productContracts).where(eq(productContracts.id, c.contractId)).limit(1);
    if (!contract || contract.termsSha256 !== plan.termsSha256) throw new Error('Speech agreement changed.');
    if (c.capability === 'transcription') {
      const grant = await rights.resolveUse({ scope: { product: 'studio', tenantId: c.tenantId, projectId: c.projectId },
        contractId: c.contractId, artifactId: c.artifactId, capability: c.capability, termsSha256: plan.termsSha256 });
      if (!grant || !plan.source || grant.contentType !== 'audio/wav' || grant.revisionId !== plan.source.revisionId ||
        grant.sha256 !== plan.source.sha256 || grant.rightsDecisionId !== plan.source.rightsDecisionId) throw new Error('Speech source changed.');
    }
  }
  async function authorizedJob(raw: unknown) {
    const input = lookup.parse(raw);
    const row = await load(database, input);
    if (!row) throw new Error('Speech job unavailable.');
    await authorizePlan(row.plan);
    return { input, row };
  }
  return {
    async submit(raw: unknown, userId: string, signal: AbortSignal) {
      if (!enabled()) throw new Error('Speech unavailable.');
      const c = command.parse(raw);
      signal.throwIfAborted();
      const [row] = await database.select({ contract: productContracts, engagementId: productEngagements.id })
        .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
        .where(and(eq(productContracts.id, c.contractId), eq(productEngagements.tenantId, c.tenantId),
          eq(productEngagements.productKey, 'studio'))).limit(1);
      if (!row) throw new Error('Speech agreement unavailable.');
      const rateVersion = productTerms.parse(row.contract.terms).rateVersion;
      await authorize({ contract: { productKey: 'studio', tenantId: c.tenantId, engagementId: row.engagementId },
        contractId: c.contractId, scope: { product: 'studio', tenantId: c.tenantId, projectId: c.projectId },
        capability: c.capability, rateVersion, artifactIds: c.capability === 'transcription' ? [c.artifactId] : [] });
      const grant = c.capability === 'transcription' ? await rights.resolveUse({
        scope: { product: 'studio', tenantId: c.tenantId, projectId: c.projectId }, contractId: c.contractId,
        artifactId: c.artifactId, capability: c.capability, termsSha256: row.contract.termsSha256 }) : null;
      if (c.capability === 'transcription' && (!grant || grant.contentType !== 'audio/wav')) throw new Error('Speech source unavailable.');
      const prepared = await prepareStudioSpeechJob({ command: c, requestedBy: userId, engagementId: row.engagementId,
        termsSha256: row.contract.termsSha256, rateVersion,
        source: grant ? { revisionId: grant.revisionId, sha256: grant.sha256, rightsDecisionId: grant.rightsDecisionId } : null });
      await authorizePlan(prepared.plan);
      const storage = createStudioPrivateMedia(database);
      const registry = createStudioSpeechRegistry(database, storage);
      const work = workRequest(c, c.operationKey);
      if (!await registry.selectRoute(c.capability, work.scope, work, rateVersion)) throw new Error('Speech tariff unavailable.');
      signal.throwIfAborted();
      return database.transaction(async tx => {
        await authorizePlan(prepared.plan);
        const jobs = createPostgresJobDelivery(tx, { maxAttempts: 3, leaseMs: 120_000, retryDelayMs: 30_000 });
        const job = await jobs.submit({ ...prepared.admission, inputs: prepared.inputs });
        await tx.insert(studioMediaJobs).values({ jobId: job.id, contractId: c.contractId, kind: 'speech',
          planSha256: prepared.planSha256, plan: prepared.plan }).onConflictDoNothing();
        const [stored] = await tx.select().from(studioMediaJobs).where(eq(studioMediaJobs.jobId, job.id));
        if (!stored || stored.contractId !== c.contractId || stored.kind !== 'speech' ||
          stored.planSha256 !== prepared.planSha256) throw new Error('Speech operation conflict.');
        return { jobId: job.id, state: job.state.status };
      });
    },
    async status(raw: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      const { input, row } = await authorizedJob(raw);
      if (row.stored.cancelRequestedAt) return { jobId: input.jobId, state: row.job.state.status === 'failed' ? 'cancelled' : 'cancelling' };
      if (row.job.state.status !== 'completed') return { jobId: input.jobId, state: row.job.state.status };
      if (!row.stored.result || !row.stored.completedAt) throw new Error('Speech result unavailable.');
      const result = resultSchema.parse(row.stored.result);
      const key = studioCapabilityRequestKey(input.projectId, 'speech-job-' + input.jobId);
      const [usage] = await database.select().from(productContractUsage).where(and(eq(productContractUsage.contractId, input.contractId),
        eq(productContractUsage.requestKey, key), eq(productContractUsage.status, 'settled'),
        eq(productContractUsage.capability, row.plan.command.capability))).limit(1);
      if (!usage?.pricingSnapshot || !usage.providerReceipt || result.capability !== row.plan.command.capability) {
        throw new Error('Speech settlement unavailable.');
      }
      const pricing = normalizeCapabilityPrice(usage.pricingSnapshot);
      const receipt = normalizeCapabilityReceipt(usage.providerReceipt);
      const charge = calculateCapabilityCharge(pricing.price, receipt);
      if (pricing.price.projectId !== input.projectId || pricing.price.rateVersion !== row.plan.rateVersion ||
        charge.reserved !== usage.reservedMinor || charge.actual !== usage.actualMinor ||
        charge.providerReserved !== usage.reservedProviderCostUsdMicros ||
        charge.providerActual !== usage.actualProviderCostUsdMicros) throw new Error('Speech settlement mismatch.');
      if (result.capability === 'speech-synthesis') {
        const output = receipt.outputArtifact;
        if (!output || output.artifactId !== result.artifactId) throw new Error('Speech output mismatch.');
        const [artifact] = await database.select().from(privateArtifactRevisions).where(and(
          eq(privateArtifactRevisions.artifactId, result.artifactId), eq(privateArtifactRevisions.product, 'studio'),
          eq(privateArtifactRevisions.tenantId, input.tenantId), eq(privateArtifactRevisions.projectId, input.projectId),
          eq(privateArtifactRevisions.idempotencyKey, studioGeneratedOutputKey(input.contractId, key)),
          eq(privateArtifactRevisions.revisionId, output.revisionId), eq(privateArtifactRevisions.sha256, output.sha256),
          eq(privateArtifactRevisions.byteLength, output.byteLength), eq(privateArtifactRevisions.contentType, output.contentType),
          sql`${privateArtifactRevisions.readyAt} is not null`, sql`${privateArtifactRevisions.retiredAt} is null`)).limit(1);
        if (!artifact) throw new Error('Speech output unavailable.');
      }
      await authorizePlan(row.plan);
      return result.capability === 'speech-synthesis'
        ? { jobId: input.jobId, state: 'completed', artifactId: result.artifactId, status: 'rights-review-required' }
        : { jobId: input.jobId, state: 'completed', text: result.text, segments: result.segments };
    },
    async cancel(raw: unknown, signal: AbortSignal) {
      signal.throwIfAborted();
      const { input, row } = await authorizedJob(raw);
      return database.transaction(async tx => {
        const [job] = await tx.select().from(sharedJobs).where(and(eq(sharedJobs.id, input.jobId),
          eq(sharedJobs.tenantId, input.tenantId), eq(sharedJobs.projectId, input.projectId),
          eq(sharedJobs.product, 'studio'), eq(sharedJobs.operation, 'studio-speech-v1'))).for('update');
        if (!job) throw new Error('Speech job unavailable.');
        if (job.state.status === 'completed' || job.state.status === 'failed') return { jobId: input.jobId, state: job.state.status };
        await tx.update(studioMediaJobs).set({ cancelRequestedAt: sql`coalesce(${studioMediaJobs.cancelRequestedAt}, clock_timestamp())` })
          .where(and(eq(studioMediaJobs.jobId, input.jobId), eq(studioMediaJobs.contractId, input.contractId),
            eq(studioMediaJobs.planSha256, row.planSha256)));
        if (job.state.status === 'leased') {
          await tx.update(sharedJobs).set({ state: { status: 'reconcile', attempts: job.state.attempts, token: job.state.token },
            deliveryAt: null, leaseUntil: null }).where(eq(sharedJobs.id, input.jobId));
        }
        if (job.state.status === 'queued') {
          await tx.update(sharedJobs).set({ state: { status: 'failed', attempts: job.state.attempts }, deliveryAt: null, leaseUntil: null })
            .where(eq(sharedJobs.id, input.jobId));
          return { jobId: input.jobId, state: 'cancelled' };
        }
        // A leased or ambiguous operation retains its accounting hold until reconciled.
        return { jobId: input.jobId, state: 'cancelling' };
      });
    },
  };
}

/** Worker reauthorizes the original seat without retaining a session token.
 * Revocation, plan changes and cancellation fence dispatch and result writes. */
export function createStudioSpeechJobRegistration(database: Database): readonly [string, JobHandlerRegistration] | null {
  if (!enabled() || process.env.MKETY_STUDIO_SPEECH_WORKER_ENABLED !== 'true') return null;
  const storage = createStudioPrivateMedia(database);
  const rights = createStudioArtifactRightsService(database);
  const registry = createStudioSpeechRegistry(database, storage);
  const ledger = createProductContractService(database);
  const execute: JobHandler = async (job, signal) => {
    if (job.product !== 'studio' || job.operation !== 'studio-speech-v1') return 'not-dispatched';
    const row = await load(database, { tenantId: job.tenantId, projectId: job.projectId,
      contractId: (await database.select({ id: studioMediaJobs.contractId }).from(studioMediaJobs)
        .where(eq(studioMediaJobs.jobId, job.id)).limit(1))[0]?.id ?? '', jobId: job.id });
    if (!row) return 'not-dispatched';
    const plan = row.plan, c = plan.command, planSha256 = row.planSha256;
    async function authorize(input: StudioWorkAuthorization) {
      signal.throwIfAborted();
      const [current] = await database.select({ contract: productContracts, subject: externalIdentities.subject,
        control: studioMediaJobs, job: sharedJobs }).from(studioMediaJobs)
        .innerJoin(sharedJobs, eq(sharedJobs.id, studioMediaJobs.jobId))
        .innerJoin(productContracts, eq(productContracts.id, studioMediaJobs.contractId))
        .innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
        .innerJoin(tenantMemberships, and(eq(tenantMemberships.tenantId, productEngagements.tenantId),
          eq(tenantMemberships.userId, plan.requestedBy)))
        .innerJoin(externalIdentities, and(eq(externalIdentities.userId, plan.requestedBy), eq(externalIdentities.provider, 'zitadel')))
        .where(and(eq(studioMediaJobs.jobId, job.id), eq(productEngagements.id, plan.engagementId),
          eq(productEngagements.tenantId, c.tenantId), eq(productEngagements.productKey, 'studio'),
          eq(sharedJobs.tenantId, c.tenantId), eq(sharedJobs.projectId, c.projectId), isNull(studioMediaJobs.cancelRequestedAt))).limit(1);
      const now = new Date();
      if (!current || current.contract.id !== c.contractId || current.contract.status !== 'active' ||
        !current.contract.acceptedAt || !current.contract.provisionedAt || current.contract.startsAt > now ||
        current.contract.endsAt <= now || current.contract.termsSha256 !== plan.termsSha256 ||
        current.job.state.status !== 'leased' || current.job.state.token !== job.state.token ||
        current.job.state.expiresAt <= now.getTime() || current.control.planSha256 !== planSha256 ||
        input.contractId !== c.contractId || input.scope.product !== 'studio' || input.scope.tenantId !== c.tenantId || input.scope.projectId !== c.projectId ||
        input.capability !== c.capability) throw new Error('Speech lease unavailable.');
      const terms = productTerms.parse(current.contract.terms);
      if (!studioContractRole(terms, current.subject) || !terms.studioProjectIds?.includes(c.projectId) ||
        !terms.capabilities.includes(c.capability) || terms.rateVersion !== plan.rateVersion) throw new Error('Speech entitlement changed.');
      if (c.capability === 'transcription') {
        const grant = await rights.resolveUse({ scope: { product: 'studio', tenantId: c.tenantId, projectId: c.projectId },
          contractId: c.contractId, artifactId: c.artifactId, capability: c.capability, termsSha256: plan.termsSha256 });
        if (!grant || !plan.source || grant.contentType !== 'audio/wav' || grant.revisionId !== plan.source.revisionId ||
          grant.sha256 !== plan.source.sha256 || grant.rightsDecisionId !== plan.source.rightsDecisionId) throw new Error('Speech source changed.');
      }
      signal.throwIfAborted();
    }
    const scope = { product: 'studio' as const, tenantId: c.tenantId, projectId: c.projectId };
    const authorization = { contract: { productKey: 'studio' as const, tenantId: c.tenantId, engagementId: plan.engagementId },
      contractId: c.contractId, scope, capability: c.capability, rateVersion: plan.rateVersion,
      artifactIds: c.capability === 'transcription' ? [c.artifactId] : [] };
    try {
      await authorize(authorization);
      const operationKey = 'speech-job-' + job.id;
      const work = workRequest(c, operationKey);
      const selection = await registry.selectRoute(c.capability, scope, work, plan.rateVersion);
      if (!selection) return 'not-dispatched';
      const adapter: SharedCapabilityAdapter = c.capability === 'speech-synthesis' ? { route: selection.adapter.route,
        execute: (request, stop) => selection.adapter.execute({ ...request, scope: {
          ...request.scope, idempotencyKey: studioGeneratedOutputKey(c.contractId, studioCapabilityRequestKey(c.projectId, operationKey)),
        } }, stop) } : selection.adapter;
      const result = await executeScopedCapability({ request: work, scope, routeId: adapter.route.id, billingMode: 'managed', signal,
        resolve: async () => adapter, admit: createStudioCapabilityAdmission({ ledger, contract: authorization.contract,
          contractId: c.contractId, projectId: c.projectId, authorize: async (input) => authorize(input),
          price: async () => ({ ...selection.price }), beforeDispatch: async () => {
            await storage.prepare(signal); await selection.beforeDispatch(); await authorize(authorization);
          } }) });
      const output = result.output;
      const stored = resultSchema.parse(output.capability === 'speech-synthesis' && output.artifactIds.length === 1
        ? { capability: output.capability, artifactId: output.artifactIds[0] } : output);
      await authorize(authorization);
      const [written] = await database.update(studioMediaJobs).set({ result: stored, completedAt: new Date() })
        .where(and(eq(studioMediaJobs.jobId, job.id), eq(studioMediaJobs.planSha256, row.planSha256),
          isNull(studioMediaJobs.result), isNull(studioMediaJobs.cancelRequestedAt),
          sql`exists (select 1 from ${sharedJobs} where ${sharedJobs.id} = ${job.id} and ${sharedJobs.state}->>'status' = 'leased'
            and ${sharedJobs.state}->>'token' = ${job.state.token} and ${sharedJobs.leaseUntil} > clock_timestamp())`))
        .returning({ jobId: studioMediaJobs.jobId });
      return written ? 'completed' : 'unknown';
    } catch {
      // The provider may have received work. Never automatically retry it.
      return 'unknown';
    }
  };
  const handler: JobHandler = async (job, signal, inputs) => {
    const controller = new AbortController();
    const combined = AbortSignal.any([signal, controller.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    async function check() {
      try {
        const [current] = await database.select({ cancelled: studioMediaJobs.cancelRequestedAt, state: sharedJobs.state,
          leaseUntil: sharedJobs.leaseUntil }).from(studioMediaJobs)
          .innerJoin(sharedJobs, eq(sharedJobs.id, studioMediaJobs.jobId))
          .where(eq(studioMediaJobs.jobId, job.id)).limit(1);
        if (!current || current.cancelled || current.state.status !== 'leased' ||
          current.state.token !== job.state.token || !current.leaseUntil || current.leaseUntil.getTime() <= Date.now()) {
          controller.abort();
        }
      } catch { controller.abort(); }
      if (!finished && !combined.aborted) timer = setTimeout(() => { void check(); }, 1000);
    }
    try {
      await check();
      if (combined.aborted) return 'unknown';
      return await execute(job, combined, inputs);
    } finally {
      finished = true;
      if (timer) clearTimeout(timer);
    }
  };
  return [route, handler] as const;
}
