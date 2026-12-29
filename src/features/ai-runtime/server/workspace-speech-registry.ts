import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { normalizeCapabilityPrice } from '@/features/product-contracts/server/capability-accounting';
import type { Database } from '@/shared/db';
import { workspaceSpeechRoutes } from '@/shared/db/schema';

import { createWorkspaceSpeechConnections } from './studio-speech-connections';

const version = z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,12})?$/).refine((value) => /[1-9]/.test(value));
const base = { connectionId: z.uuid(), resource: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  region: z.string().regex(/^[a-z][a-z0-9]{1,40}$/), modelVersion: version, rateVersion: version, credits: rate, usdMicros: rate };
const policySchema = z.discriminatedUnion('capability', [
  z.strictObject({ ...base, capability: z.literal('speech-synthesis'), voice: z.string().regex(/^en-US-[A-Za-z]+Neural$/),
    maxCharacters: z.number().int().min(1).max(2000) }),
  z.strictObject({ ...base, capability: z.literal('transcription'), maxSeconds: z.number().int().min(1).max(120) }),
]);
type Policy = z.infer<typeof policySchema>;
type VoiceCapability = Policy['capability'];
const enabled = () => process.env.MKETY_WORKSPACE_VOICE_ENABLED === 'true';
export function createWorkspaceSpeechRegistry(database: Database) {
  const connections = createWorkspaceSpeechConnections(database);
  async function credentials(policy: Policy) {
    const connection = await connections.resolve(policy.connectionId);
    if (connection.resource !== policy.resource || connection.region !== policy.region) throw new Error('Workspace Speech connection unavailable.');
    return connection;
  }
  async function select(capability: VoiceCapability) {
    if (!enabled()) return null;
    const [row] = await database.select().from(workspaceSpeechRoutes).where(and(eq(workspaceSpeechRoutes.capability, capability),
      eq(workspaceSpeechRoutes.enabled, true))).limit(1);
    if (!row) return null;
    const policy = policySchema.parse(row.policy);
    if (policy.capability !== capability || policy.rateVersion !== row.rateVersion) throw new Error('Workspace Speech policy unavailable.');
    const connection = await credentials(policy);
    return { row, policy, connection };
  }
  return {
    select,
    async approve(raw: unknown, actor: string, now = new Date()) {
      const policy = policySchema.parse(raw);
      await credentials(policy);
      if (!actor) throw new Error('Workspace Speech approval unavailable.');
      normalizeCapabilityPrice({ routeId: 'fixture', provider: 'azure-speech', deployment: policy.resource, version: policy.modelVersion,
        projectId: 'fixture', rateVersion: policy.rateVersion, arithmetic: 'decimal-v1', meters: [{
          meter: policy.capability === 'speech-synthesis' ? 'speech-characters' : 'audio-seconds',
          maxQuantity: String(policy.capability === 'speech-synthesis' ? policy.maxCharacters : policy.maxSeconds),
          minorPerUnit: policy.credits, providerUsdMicrosPerUnit: policy.usdMicros,
        }] });
      await database.insert(workspaceSpeechRoutes).values({ capability: policy.capability, rateVersion: policy.rateVersion,
        policy, enabled: false, approvedBy: actor, approvedAt: now, changedBy: actor, changedAt: now });
    },
    async setEnabled(id: string, value: boolean, actor: string, now = new Date()) {
      if (!z.uuid().safeParse(id).success || !actor || typeof value !== 'boolean') throw new Error('Workspace Speech action unavailable.');
      const [row] = await database.select().from(workspaceSpeechRoutes).where(eq(workspaceSpeechRoutes.id, id));
      if (!row) throw new Error('Workspace Speech route unavailable.');
      if (value) await credentials(policySchema.parse(row.policy));
      await database.update(workspaceSpeechRoutes).set({ enabled: value, changedBy: actor, changedAt: now }).where(eq(workspaceSpeechRoutes.id, id));
    },
    async options() {
      if (!enabled()) return { synthesis: null, dictation: null };
      const [synthesis, dictation] = await Promise.all([select('speech-synthesis').catch(() => null), select('transcription').catch(() => null)]);
      return { synthesis: synthesis?.policy.capability === 'speech-synthesis' ? { maxCharacters: synthesis.policy.maxCharacters, voice: synthesis.policy.voice, creditsPerCharacter: synthesis.policy.credits } : null,
        dictation: dictation?.policy.capability === 'transcription' ? { maxSeconds: dictation.policy.maxSeconds, creditsPerSecond: dictation.policy.credits } : null };
    },
  };
}
