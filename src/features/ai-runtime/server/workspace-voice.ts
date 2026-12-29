import { createHash } from 'node:crypto';

import type { Database } from '@/shared/db';

import { createWorkspaceCapabilityAdmission } from './workspace-capability-admission';
import { createWorkspaceSpeechRegistry } from './workspace-speech-registry';
import type { CapabilityRoute, SharedCapabilityAdapter, SharedCapabilityRequest } from '../providers/capability-contracts';
import { executeScopedCapability } from '../providers/capability-runtime';
import { createMediaCapability, createWorkspaceDictationCapability } from '../providers/capability-transports';
import { standardSpeechCharacters, wholeSecondPcmWav } from '../providers/speech-metering';

type Work = { kind: 'read-aloud'; text: string } | { kind: 'dictation'; bytes: ArrayBuffer };
export async function runWorkspaceVoice(input: {
  database: Database; tenantId: string; projectId: string; userId: string; operationKey: string;
  work: Work; signal: AbortSignal; authorize(): Promise<void>;
}) {
  await input.authorize();
  const capability = input.work.kind === 'read-aloud' ? 'speech-synthesis' : 'transcription';
  const registry = createWorkspaceSpeechRegistry(input.database);
  const selected = await registry.select(capability);
  if (!selected) throw new Error('Workspace Voice unavailable.');
  const { row, policy, connection } = selected;
  const authorize = async () => {
    input.signal.throwIfAborted();
    await input.authorize();
    const current = await registry.select(capability);
    if (!current || current.row.id !== row.id || JSON.stringify(current.policy) !== JSON.stringify(policy) ||
      current.connection.apiKey !== connection.apiKey) throw new Error('Workspace Voice approval changed.');
  };
  const scope = { tenantId: input.tenantId, projectId: input.projectId, product: 'ai-workspace' as const };
  const idempotencyKey = 'voice-' + createHash('sha256').update(JSON.stringify([input.userId, input.operationKey])).digest('hex');
  const requestScope = { ...scope, idempotencyKey };
  const route: CapabilityRoute = { id: row.id, provider: 'azure-speech', deployment: policy.resource + ':' + policy.capability,
    version: policy.modelVersion, capability, allowedProducts: ['ai-workspace'], enabled: true, billingClass: 'azure-direct' };
  let audio: Uint8Array<ArrayBuffer> | undefined;
  let adapter: SharedCapabilityAdapter;
  let request: SharedCapabilityRequest;
  let quantity: number;
  let artifactId: string | undefined;
  if (input.work.kind === 'read-aloud' && policy.capability === 'speech-synthesis') {
    quantity = standardSpeechCharacters(input.work.text);
    if (quantity > policy.maxCharacters) throw new Error('Read-aloud exceeds approved profile.');
    request = { capability: 'speech-synthesis', scope: requestScope, text: input.work.text, voice: policy.voice, locale: 'en-US', format: 'wav' };
    adapter = createMediaCapability(route, { kind: 'speech-synthesis', region: policy.region,
      apiKey: connection.apiKey, voices: [policy.voice], metering: 'standard-ascii-v1' },
      async (requestedScope, output, signal) => {
        signal.throwIfAborted();
        if (requestedScope.idempotencyKey !== idempotencyKey || output.mimeType !== 'audio/wav') throw new Error('Read-aloud output unavailable.');
        audio = new Uint8Array(output.bytes);
        return crypto.randomUUID();
      });
  } else if (input.work.kind === 'dictation' && policy.capability === 'transcription') {
    quantity = wholeSecondPcmWav(input.work.bytes);
    if (quantity > policy.maxSeconds) throw new Error('Dictation exceeds approved profile.');
    artifactId = crypto.randomUUID();
    request = { capability: 'transcription', scope: requestScope, artifactId, locale: 'en-US' };
    adapter = createWorkspaceDictationCapability(route, { endpoint: `https://${policy.resource}.cognitiveservices.azure.com`,
      apiKey: connection.apiKey, maxSeconds: quantity, inputId: artifactId, bytes: input.work.bytes });
  } else throw new Error('Workspace Voice route mismatch.');
  const result = await executeScopedCapability({ scope, routeId: route.id, billingMode: 'managed', signal: input.signal,
    request, resolve: async () => adapter,
    admit: createWorkspaceCapabilityAdmission({ tenantId: input.tenantId, projectId: input.projectId, routeId: route.id,
      speech: { rateVersion: policy.rateVersion, capability, quantity, artifactId, credits: policy.credits, usdMicros: policy.usdMicros },
      authorize }),
  });
  await input.authorize();
  if (result.output.capability === 'transcription') return { kind: 'dictation' as const, text: result.output.text };
  if (result.output.capability === 'speech-synthesis' && audio) return { kind: 'read-aloud' as const, audio };
  throw new Error('Workspace Voice output unavailable.');
}
