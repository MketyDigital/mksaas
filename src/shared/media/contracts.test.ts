import {
  assertSourceFidelity,
  renderRequestSchema,
  selectMediaCompute,
  trackingRequestSchema,
  validateTrackingObservations,
  type VideoGenerator,
  videoRequestSchema,
} from './contracts';

const scope = { product: 'factsport-tv', tenantId: 'tenant-a', projectId: 'project-a' };
const source = { artifactId: 'source-a', revisionId: 'rev-a', sha256: 'a'.repeat(64), rightsDecisionId: 'rights-a' };
const base = { scope, prompt: 'Animate the approved highlight.', aspectRatio: '16:9' };
const output = {
  artifact: { artifactId: 'output-a', revisionId: 'rev-b', sha256: 'b'.repeat(64) },
  receipt: { adapterId: 'offline', version: 'v1' },
  durationMs: 20_000,
};

describe('offline media contracts', () => {
  it('passes all four modes to the same generator contract', async () => {
    const generate: VideoGenerator['generate'] = async () => output;
    const signal = new AbortController().signal;
    for (const request of [
      { ...base, mode: 'text', durationMs: 20_000 },
      { ...base, mode: 'image', durationMs: 20_000, source },
      { ...base, mode: 'audio', durationMs: 20_000, source },
      { ...base, mode: 'video', sourceDurationMs: 20_000, source },
    ]) {
      await expect(generate(videoRequestSchema.parse(request), signal)).resolves.toEqual(output);
    }
    expect(() => videoRequestSchema.parse({ ...base, mode: 'audio', durationMs: 20_000 })).toThrow();
    expect(() =>
      videoRequestSchema.parse({
        ...base,
        mode: 'image',
        durationMs: 20_000,
        source: { ...source, url: 'https://example.test' },
      }),
    ).toThrow();
  });

  it('requires source timing and quality review bound to both artifact digests', () => {
    const request = videoRequestSchema.parse({ ...base, mode: 'video', source, sourceDurationMs: 20_000 });
    if (request.mode !== 'video') throw new Error('Unexpected fixture mode.');
    const review = {
      sourceSha256: source.sha256,
      outputSha256: output.artifact.sha256,
      reviewId: 'review-a',
      outputDurationMs: output.durationMs,
      motion: 'passed',
      timing: 'passed',
      facts: 'passed',
    };
    expect(() => assertSourceFidelity(request, output, review, 34)).not.toThrow();
    for (const changed of [
      { ...review, outputSha256: source.sha256 },
      { ...review, facts: 'failed' },
      { ...review, motion: 'failed' },
      { ...review, outputDurationMs: 19_000 },
    ])
      expect(() => assertSourceFidelity(request, output, changed, 34)).toThrow();
    expect(() =>
      assertSourceFidelity(request, { ...output, durationMs: 19_000 }, { ...review, outputDurationMs: 19_000 }, 34),
    ).toThrow();
  });

  it('checks observation geometry, timing and confidence', () => {
    const request = trackingRequestSchema.parse({ scope, source, sourceDurationMs: 20_000 });
    const hit = { timeMs: 100, trackId: 'ball-a', kind: 'ball', confidence: 0.9, box: [0.1, 0.2, 0.1, 0.1] };
    expect(validateTrackingObservations(request, [hit])).toEqual([hit]);
    for (const observation of [
      { ...hit, timeMs: 20_000 },
      { ...hit, box: [0.9, 0.2, 0.3, 0.1] },
      { ...hit, confidence: 1.1 },
    ])
      expect(() => validateTrackingObservations(request, [observation])).toThrow();
  });

  it.each(['match-story', 'weekend-roundup'])('validates ordered CPU scenes for %s', (template) => {
    const request = {
      scope,
      template,
      durationMs: 180_000,
      scenes: [{ startMs: 0, endMs: 180_000, factIds: ['match-a'], graphic: 'scoreboard' }],
    };
    expect(renderRequestSchema.safeParse(request).success).toBe(true);
    expect(renderRequestSchema.safeParse({ ...request, durationMs: 179_000 }).success).toBe(false);
    expect(renderRequestSchema.safeParse({ ...request, scenes: [{ ...request.scenes[0], startMs: 1 }] }).success).toBe(
      false,
    );
    expect(renderRequestSchema.safeParse({ ...request, script: 'arbitrary code' }).success).toBe(false);
  });

  it('keeps rendering on CPU by default and queues when a GPU slot is busy', () => {
    expect(selectMediaCompute('generate', { a100: 0, t4: 0 })).toBe('a100');
    expect(selectMediaCompute('generate', { a100: 1, t4: 0 })).toBe('queue');
    expect(selectMediaCompute('render', { a100: 0, t4: 0 })).toBe('cpu');
    expect(selectMediaCompute('track', { a100: 0, t4: 0 }, true)).toBe('t4');
    expect(selectMediaCompute('track', { a100: 0, t4: 1 }, true)).toBe('queue');
  });
});
