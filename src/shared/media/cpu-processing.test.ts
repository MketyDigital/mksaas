import { planCpuProcessing } from './cpu-processing';

const source = { artifactId: '00000000-0000-4000-8000-000000000001', revisionId: '00000000-0000-4000-8000-000000000002',
  rightsDecisionId: '00000000-0000-4000-8000-000000000003', sha256: 'a'.repeat(64), durationMs: 10000 };
const soundtrack = { ...source, artifactId: '00000000-0000-4000-8000-000000000004', contentType: 'audio/wav' as const };

it('plans bounded CPU-only trim, resize, compression, thumbnail and video-only join', () => {
  const trim = planCpuProcessing({ operation: 'trim', source, startMs: 1000, endMs: 4500 });
  expect(trim.expectedDurationMs).toBe(3500);
  expect(trim.args).toContain('3.500');
  expect(trim.compute).toBe('cpu');
  expect(trim.maxOutputBytes).toBe(24_000_000);
  expect(trim.args).toContain('veryfast');
  expect(planCpuProcessing({ operation: 'resize', source, resolution: '720p' }).args.join(' ')).toContain('scale=1280:720');
  expect(planCpuProcessing({ operation: 'compress', source, quality: 'compact' }).args).toContain('30');
  expect(planCpuProcessing({ operation: 'thumbnail', source, atMs: 1000 }).output).toBe('output.png');
  const mix = planCpuProcessing({ operation: 'mix', source, soundtrack, originalVolume: 0.4, soundtrackVolume: 0.6 });
  expect(mix.sources).toEqual([source, soundtrack]);
  expect(mix.audioMix?.args).toContain('input-1.wav');
  expect(mix.audioMix?.maxBytes).toBe(32_000_000);
  expect(mix.args).toContain('mixed-audio.m4a');
  expect(mix.args).toContain('copy');
  expect(mix.args).not.toContain('-filter_complex');
  expect(mix.audioMix?.args).toContain('wav');
  expect(mix.audioMix?.args).toContain('-filter_complex_threads');
  expect(mix.audioMix?.args.join(' ')).toContain('apad=whole_dur=10.000');
  expect(mix.audioMix?.args.join(' ')).toContain('amix=inputs=2:duration=longest:normalize=0');
  expect(mix.audioMix?.args.join(' ')).toContain('atrim=duration=10.000');
  expect(mix.audioMix?.args.join(' ')).not.toContain('apad=pad_dur');
  expect(mix.audioMix?.args.join(' ').match(/apad=/g)).toHaveLength(1);
  const join = planCpuProcessing({ operation: 'join', sources: [source, source] });
  expect(join.expectedDurationMs).toBe(20000);
  expect(join.args).toContain('-an');
  expect(join.args.join(' ')).toContain('concat=n=2:v=1:a=0');
});
it('rejects untrusted paths, arbitrary switches and invalid intervals', () => {
  expect(() => planCpuProcessing({ operation: 'trim', source, startMs: 9000, endMs: 11000 })).toThrow('interval');
  expect(() => planCpuProcessing({ operation: 'thumbnail', source, atMs: 10000 })).toThrow('outside');
  expect(() => planCpuProcessing({ operation: 'compress', source: { ...source, path: 'https://example.org' }, quality: 'compact' })).toThrow();
  expect(() => planCpuProcessing({ operation: 'resize', source, resolution: '-i malicious' })).toThrow();
  expect(() => planCpuProcessing({ operation: 'join', sources: [{ ...source, durationMs: 1800000 }, source] })).toThrow('duration limit');
  expect(() => planCpuProcessing({ operation: 'mix', source, soundtrack: { ...soundtrack, contentType: 'audio/mpeg' }, originalVolume: 0.4, soundtrackVolume: 0.6 })).toThrow();
});
