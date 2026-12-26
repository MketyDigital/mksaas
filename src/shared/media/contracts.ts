import { z } from 'zod';

const identifier = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const durationMs = z.number().int().positive().max(1_800_000);
const timeMs = z.number().int().nonnegative().max(1_800_000);
const scope = z.strictObject({
  product: z.enum(['studio', 'factsport-tv']),
  tenantId: identifier,
  projectId: identifier,
});
const reference = z.strictObject({
  artifactId: identifier,
  revisionId: identifier,
  sha256: digest,
  rightsDecisionId: identifier,
});
const base = {
  scope,
  prompt: z.string().trim().min(1).max(4000),
  aspectRatio: z.enum(['16:9', '9:16', '1:1']),
  resolution: z.enum(['720p', '1080p']).optional(),
};

/** References are resolved against the authorized project before adapter invocation. */
export const videoRequestSchema = z.discriminatedUnion('mode', [
  z.strictObject({ ...base, mode: z.literal('text'), durationMs }),
  z.strictObject({ ...base, mode: z.literal('image'), durationMs, source: reference }),
  z.strictObject({ ...base, mode: z.literal('audio'), durationMs, source: reference }),
  z.strictObject({ ...base, mode: z.literal('video'), source: reference, sourceDurationMs: durationMs }),
]);

export const trackingRequestSchema = z.strictObject({
  scope,
  source: reference,
  sourceDurationMs: durationMs,
});

const trackObservation = z
  .strictObject({
    timeMs,
    trackId: identifier,
    kind: z.enum(['player', 'ball', 'official']),
    confidence: z.number().min(0).max(1),
    box: z.tuple([
      z.number().min(0).max(1),
      z.number().min(0).max(1),
      z.number().gt(0).max(1),
      z.number().gt(0).max(1),
    ]),
  })
  .refine(({ box: [left, top, width, height] }) => left + width <= 1 && top + height <= 1);

const scene = z.strictObject({
  startMs: timeMs,
  endMs: durationMs,
  factIds: z.array(identifier).max(32),
  graphic: z.enum(['title', 'scoreboard', 'timeline', 'standings', 'credits']),
});
export const renderRequestSchema = z
  .strictObject({
    scope,
    template: z.enum(['match-story', 'weekend-roundup']),
    durationMs,
    scenes: z.array(scene).min(1).max(128),
  })
  .refine(({ scenes, durationMs }) => {
    let end = 0;
    for (const scene of scenes) {
      if (scene.startMs !== end || scene.endMs <= end || scene.endMs > durationMs) return false;
      end = scene.endMs;
    }
    return end === durationMs;
  }, 'Scenes must cover the output in order without gaps or overlaps.');

type Reference = z.infer<typeof reference>;
type TrackingRequest = z.infer<typeof trackingRequestSchema>;
type TrackObservation = z.infer<typeof trackObservation>;
type RenderRequest = z.infer<typeof renderRequestSchema>;
export type VideoRequest = z.infer<typeof videoRequestSchema>;

interface MediaReceipt {
  adapterId: string;
  version: string;
}

interface MediaOutput {
  artifact: Omit<Reference, 'rightsDecisionId'>;
  durationMs: number;
  receipt: MediaReceipt;
}

export interface VideoGenerator {
  generate(request: VideoRequest, signal: AbortSignal): Promise<MediaOutput>;
}

export interface SportsTracker {
  track(
    request: TrackingRequest,
    signal: AbortSignal,
  ): Promise<{ observations: TrackObservation[]; receipt: MediaReceipt }>;
}

export interface MediaRenderer {
  render(request: RenderRequest, signal: AbortSignal): Promise<MediaOutput>;
}

export function validateTrackingObservations(request: TrackingRequest, value: unknown) {
  const observations = z.array(trackObservation).max(20_000).parse(value);
  if (observations.some(({ timeMs }) => timeMs >= request.sourceDurationMs)) {
    throw new Error('Tracking observation falls outside the source clip.');
  }
  return observations;
}

const qualityReport = z.strictObject({
  sourceSha256: digest,
  outputSha256: digest,
  outputDurationMs: durationMs,
  reviewId: identifier,
  motion: z.enum(['passed', 'failed']),
  facts: z.enum(['passed', 'failed']),
  timing: z.enum(['passed', 'failed']),
});

export function assertSourceFidelity(
  request: Extract<VideoRequest, { mode: 'video' }>,
  output: MediaOutput,
  evidence: unknown,
  frameToleranceMs: number,
): void {
  const review = qualityReport.parse(evidence);
  if (
    !Number.isInteger(frameToleranceMs) ||
    frameToleranceMs < 0 ||
    frameToleranceMs > 50 ||
    review.sourceSha256 !== request.source.sha256 ||
    review.outputSha256 !== output.artifact.sha256 ||
    review.outputDurationMs !== output.durationMs ||
    Math.abs(review.outputDurationMs - request.sourceDurationMs) > frameToleranceMs ||
    review.motion !== 'passed' ||
    review.facts !== 'passed' ||
    review.timing !== 'passed'
  ) {
    throw new Error('Video output failed source fidelity review.');
  }
}

export type MediaWork = 'generate' | 'track' | 'render';
export type MediaCompute = 'cpu' | 'a100' | 't4';

/** The caller must reserve GPU slots atomically against aggregate usage across products and revisions. */
export function selectMediaCompute(
  work: MediaWork,
  running: Readonly<{ a100: number; t4: number }>,
  approvedT4 = false,
): MediaCompute | 'queue' {
  if (work === 'generate') return running.a100 === 0 ? 'a100' : 'queue';
  if (!approvedT4) return 'cpu';
  return running.t4 === 0 ? 't4' : 'queue';
}
