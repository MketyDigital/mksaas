import { z } from 'zod';

import { validateIndexedVideoEvidence } from './indexed-video-evidence';
import type { VideoIndexScope } from './video-index-lifecycle';

const timed = z.strictObject({
  start: z.string().min(1).max(32).optional(),
  end: z.string().min(1).max(32).optional(),
  adjustedStart: z.string().min(1).max(32).optional(),
  adjustedEnd: z.string().min(1).max(32).optional(),
});
const instanceList = z.array(timed).max(5000);
const insight = z.record(z.string(), z.unknown()).and(z.strictObject({
  instances: instanceList.optional(),
  text: z.string().max(2000).optional(),
  name: z.string().max(500).optional(),
  description: z.string().max(2000).optional(),
}));
const responseSchema = z.union([
  z.strictObject({ videos: z.array(z.strictObject({
    insights: z.record(z.string(), z.unknown()),
  })).min(1).max(1) }),
  z.strictObject({ insights: z.record(z.string(), z.unknown()) }),
]);

function timestampMs(raw: string) {
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(raw);
  if (!match) throw new Error('Video Indexer returned an unsupported timestamp.');
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number((match[4] ?? '').padEnd(3, '0'));
  if (minutes > 59 || seconds > 59) throw new Error('Video Indexer returned an invalid timestamp.');
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

function entries(raw: unknown, kind: 'transcript' | 'ocr' | 'scene' | 'label') {
  const list = z.array(insight).max(5000).parse(raw ?? []);
  const result: Array<{ startMs: number; endMs: number; text: string }> = [];
  for (const item of list) {
    const text = (kind === 'label' ? item.name ?? item.text : item.text ?? item.description)?.trim();
    if (!text) continue;
    for (const instance of item.instances ?? []) {
      const start = instance.adjustedStart ?? instance.start;
      const end = instance.adjustedEnd ?? instance.end;
      if (!start || !end) throw new Error('Video Indexer evidence is missing a time range.');
      result.push({ startMs: timestampMs(start), endMs: timestampMs(end), text });
      if (result.length > 5000) throw new Error('Video Indexer evidence entry limit exceeded.');
    }
  }
  return result;
}

/** Convert only time-bounded, non-identity insights into the internal evidence
 * contract. Bind digest, duration, preset and version from trusted scope data,
 * not from the provider payload.
 */
export function normalizeVideoIndexerEvidence(raw: unknown, rawScope: unknown) {
  const scope = z.strictObject({
    product: z.enum(['studio', 'factsport-tv']),
    tenantId: z.uuid(),
    projectId: z.uuid(),
    contractId: z.uuid(),
    artifactId: z.uuid(),
    revisionId: z.uuid(),
    rightsDecisionId: z.uuid(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    sourceDurationMs: z.number().int().positive().max(1800000),
    preset: z.enum(['standard-video', 'standard-audio']),
    version: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),
  }).parse(rawScope) as VideoIndexScope;
  const response = responseSchema.parse(raw);
  const providerInsights = 'videos' in response ? response.videos[0]?.insights : response.insights;
  if (!providerInsights) throw new Error('Video Indexer insights are unavailable.');
  if (new TextEncoder().encode(JSON.stringify(providerInsights)).byteLength > 4_000_000) {
    throw new Error('Video Indexer response size exceeded.');
  }
  const parsed = z.record(z.string(), z.unknown()).parse(providerInsights);
  const evidence = {
    sourceSha256: scope.sourceSha256,
    sourceDurationMs: scope.sourceDurationMs,
    preset: scope.preset,
    version: scope.version,
    transcript: entries(parsed.transcript, 'transcript'),
    observations: [
      ...entries(parsed.ocr, 'ocr').map((item) => ({ ...item, kind: 'ocr' as const })),
      ...entries(parsed.scenes, 'scene').map((item) => ({ ...item, kind: 'scene' as const })),
      ...entries(parsed.labels, 'label').map((item) => ({ ...item, kind: 'label' as const })),
    ],
  };
  return validateIndexedVideoEvidence(evidence, scope.sourceSha256);
}
