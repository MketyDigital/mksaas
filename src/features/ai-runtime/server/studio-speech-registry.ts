import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import type { Database } from '@/shared/db';
import { studioSpeechRoutes } from '@/shared/db/schema';
import { standardSpeechCharacters, wholeSecondPcmWav } from '../providers/speech-metering';
import type { CapabilityRoute, SharedCapabilityRequest } from '../providers/capability-contracts';
import type { createStudioPrivateMedia } from './studio-private-media';
import { createStudioSpeechConnections } from './studio-speech-connections';

const version = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine((value) => /[1-9]/.test(value));
const base = { connectionId: z.uuid(), rateVersion: version, resource: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  region: z.string().regex(/^[a-z][a-z0-9]{1,40}$/), modelVersion: version,
  minorPerUnit: rate, providerUsdMicrosPerUnit: rate };
const policySchema = z.discriminatedUnion('capability', [
  z.strictObject({ ...base, capability: z.literal('speech-synthesis'), profile: z.literal('standard-ascii-v1'),
    voice: z.string().regex(/^en-US-[A-Za-z]+Neural$/), locale: z.literal('en-US'), maxCharacters: z.number().int().min(1).max(2000) }),
  z.strictObject({ ...base, capability: z.literal('transcription'), profile: z.literal('whole-second-pcm-v1'),
    maxSeconds: z.number().int().min(1).max(120) }),
]);
type Policy = z.infer<typeof policySchema>;
type Row = typeof studioSpeechRoutes.$inferSelect;
function enabled() {
  return process.env.MKETY_STUDIO_CAPABILITIES_ENABLED === 'true' && process.env.MKETY_STUDIO_SPEECH_ENABLED === 'true';
}
function price(row: Row, policy: Policy, projectId: string, quantity: number) {
  const value = { arithmetic: 'decimal-v1' as const, rateVersion: policy.rateVersion, routeId: row.id,
    provider: 'azure-speech', deployment: policy.resource + ':' + policy.profile, version: policy.modelVersion,
    meters: [{ meter: policy.capability === 'speech-synthesis' ? 'speech-characters' : 'audio-seconds',
      maxQuantity: String(quantity), minorPerUnit: policy.minorPerUnit, providerUsdMicrosPerUnit: policy.providerUsdMicrosPerUnit }] };
  normalizeCapabilityPrice({ ...value, projectId });
  return value;
}
export function createStudioSpeechRegistry(database: Database, storage?: ReturnType<typeof createStudioPrivateMedia>) {
  const connections = createStudioSpeechConnections(database);
  async function credentials(policy: Policy) {
    const connection = await connections.resolve(policy.connectionId);
    if (connection.resource !== policy.resource || connection.region !== policy.region) throw new Error('Approved Speech resource unavailable.');
    return connection.apiKey;
  }
  return {
    async approve(raw: unknown, actor: string, now = new Date()) {
      const policy = policySchema.parse(raw);
      if (!actor) throw new Error('Speech approval unavailable.');
      await credentials(policy);
      const candidate = { id: crypto.randomUUID(), capability: policy.capability, rateVersion: policy.rateVersion, policy,
        enabled: false, approvedBy: actor, approvedAt: now, changedBy: actor, changedAt: now };
      price(candidate, policy, 'fixture', policy.capability === 'speech-synthesis' ? policy.maxCharacters : policy.maxSeconds);
      const [row] = await database.insert(studioSpeechRoutes).values(candidate)
        .onConflictDoNothing({ target: [studioSpeechRoutes.rateVersion, studioSpeechRoutes.capability] }).returning({ id: studioSpeechRoutes.id });
      if (!row) throw new Error('Speech rate version already exists.');
      return row;
    },
    async setEnabled(id: string, value: boolean, actor: string, now = new Date()) {
      if (!z.uuid().safeParse(id).success || !actor || typeof value !== 'boolean') throw new Error('Speech action unavailable.');
      const [row] = await database.select().from(studioSpeechRoutes).where(eq(studioSpeechRoutes.id, id)).limit(1);
      if (!row) throw new Error('Speech route unavailable.');
      if (value) await credentials(policySchema.parse(row.policy));
      await database.update(studioSpeechRoutes).set({ enabled: value, changedBy: actor, changedAt: now }).where(eq(studioSpeechRoutes.id, id));
    },
    async selectRoute(capability: SharedCapabilityRequest['capability'], scope: Omit<SharedCapabilityRequest['scope'], 'idempotencyKey'>,
      request: SharedCapabilityRequest, rateVersion: string) {
      if (!enabled() || !storage || !['speech-synthesis', 'transcription'].includes(capability) ||
        scope.product !== 'studio' || request.scope.product !== scope.product || request.scope.tenantId !== scope.tenantId ||
        request.scope.projectId !== scope.projectId || request.capability !== capability) return null;
      const [row] = await database.select().from(studioSpeechRoutes).where(and(eq(studioSpeechRoutes.rateVersion, rateVersion),
        eq(studioSpeechRoutes.capability, capability), eq(studioSpeechRoutes.enabled, true))).limit(1);
      if (!row) return null;
      const policy = policySchema.parse(row.policy);
      if (policy.capability !== capability || policy.rateVersion !== rateVersion) return null;
      const apiKey = await credentials(policy);
      let quantity: number;
      if (policy.capability === 'speech-synthesis' && request.capability === 'speech-synthesis') {
        quantity = standardSpeechCharacters(request.text);
        if (quantity > policy.maxCharacters || request.voice !== policy.voice || request.locale !== policy.locale) throw new Error('Speech request exceeds approved profile.');
      } else if (policy.capability === 'transcription' && request.capability === 'transcription') {
        // Studio runtime authorizes the source before route selection. Measure
        // the immutable local WAV before admission; never reserve for an unknown file.
        const signal = AbortSignal.timeout(10_000);
        const artifact = await storage.content.resolve(scope, request.artifactId, signal);
        if (artifact.contentType !== 'audio/wav' || artifact.byteLength > 12_000_000) throw new Error('Approved PCM WAV unavailable.');
        quantity = wholeSecondPcmWav(await storage.content.read(artifact, artifact.byteLength, signal));
        if (quantity > policy.maxSeconds) throw new Error('Speech request exceeds approved duration.');
      } else return null;
      const selected = price(row, policy, scope.projectId, quantity);
      const route: CapabilityRoute = { id: row.id, provider: selected.provider, deployment: selected.deployment,
        version: selected.version, capability: policy.capability, allowedProducts: ['studio'], enabled: true, billingClass: 'azure-direct' };
      const adapter = policy.capability === 'speech-synthesis'
        ? storage.media(route, { kind: 'speech-synthesis', region: policy.region, apiKey, voices: [policy.voice], metering: policy.profile })
        : storage.transcription(route, { endpoint: `https://${policy.resource}.cognitiveservices.azure.com`, apiKey, metering: policy.profile, maxSeconds: quantity });
      return { adapter, price: selected, async beforeDispatch() {
        const [current] = await database.select().from(studioSpeechRoutes).where(and(eq(studioSpeechRoutes.id, row.id),
          eq(studioSpeechRoutes.enabled, true))).limit(1);
        if (!enabled() || !current || JSON.stringify(policySchema.parse(current.policy)) !== JSON.stringify(policy) ||
          await credentials(policy) !== apiKey) throw new Error('Speech route paused or changed.');
      } };
    },
  };
}
