import { normalizeVideoIndexerEvidence } from './video-indexer-evidence';
import type { VideoIndexScope } from './video-index-lifecycle';

const scope: VideoIndexScope = {
  product: 'studio',
  tenantId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  contractId: '33333333-3333-4333-8333-333333333333',
  artifactId: '44444444-4444-4444-8444-444444444444',
  revisionId: '55555555-5555-4555-8555-555555555555',
  rightsDecisionId: '66666666-6666-4666-8666-666666666666',
  sourceSha256: 'a'.repeat(64),
  sourceDurationMs: 5000,
  preset: 'standard-video',
  version: 'indexer-v1',
};

describe('normalizeVideoIndexerEvidence', () => {
  test('maps only timed transcript, OCR, scene and label data and binds trusted scope', () => {
    const result = normalizeVideoIndexerEvidence({
      state: 'Processed',
      videos: [{
        insights: {
          version: 'provider-version-is-not-authority',
          transcript: [{ text: 'A player says pass.', instances: [{ start: '0:00:01.250', end: '0:00:02.000' }] }],
          ocr: [{ text: 'SCORE 1-0', instances: [{ start: '00:00:02.000', end: '00:00:03.000' }] }],
          scenes: [{ description: 'A wide field view.', instances: [{ adjustedStart: '00:00:00.000', adjustedEnd: '00:00:05.000' }] }],
          labels: [{ name: 'football', instances: [{ start: '00:00:00.000', end: '00:00:05.000' }] }],
          faces: [{ name: 'Ignored Name', instances: [{ start: '00:00:01.000', end: '00:00:02.000' }] }],
        },
      }],
    }, scope);

    expect(result).toEqual({
      sourceSha256: scope.sourceSha256,
      sourceDurationMs: scope.sourceDurationMs,
      preset: scope.preset,
      version: scope.version,
      transcript: [{ startMs: 1250, endMs: 2000, text: 'A player says pass.' }],
      observations: [
        { startMs: 2000, endMs: 3000, text: 'SCORE 1-0', kind: 'ocr' },
        { startMs: 0, endMs: 5000, text: 'A wide field view.', kind: 'scene' },
        { startMs: 0, endMs: 5000, text: 'football', kind: 'label' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('Ignored Name');
    expect(result.sourceSha256).toBe(scope.sourceSha256);
  });

  test('rejects provider timestamps outside the authorized source duration', () => {
    expect(() => normalizeVideoIndexerEvidence({
      insights: {
        transcript: [{ text: 'late text', instances: [{ start: '00:00:06.000', end: '00:00:07.000' }] }],
      },
    }, scope)).toThrow('Invalid indexed media interval');
  });

  test('rejects malformed timestamps and oversized payloads', () => {
    expect(() => normalizeVideoIndexerEvidence({
      insights: { transcript: [{ text: 'bad time', instances: [{ start: 'tomorrow', end: '00:00:01.000' }] }] },
    }, scope)).toThrow('unsupported timestamp');
    expect(() => normalizeVideoIndexerEvidence({
      insights: { transcript: [{ text: 'x'.repeat(2000), instances: [{ start: '00:00:00.000', end: '00:00:01.000' }] }] },
    }, { ...scope, sourceSha256: 'a'.repeat(64) })).not.toThrow();
    expect(() => normalizeVideoIndexerEvidence({
      insights: { transcript: [], padding: 'x'.repeat(4_000_001) },
    }, scope)).toThrow('response size exceeded');
  });
});
