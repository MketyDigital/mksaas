import { planCpuProcessing } from './cpu-processing';
const source = { artifactId: '00000000-0000-4000-8000-000000000001', revisionId: '00000000-0000-4000-8000-000000000002', rightsDecisionId: '00000000-0000-4000-8000-000000000003', sha256: 'a'.repeat(64), durationMs: 1000 };
it('mixes two approved MP4 audio streams with bounded gain and original duration', () => {
  const plan = planCpuProcessing({ operation: 'mix', source, soundtrack: source, originalVolume: 0.5, soundtrackVolume: 0.25 });
  expect(plan.sources).toHaveLength(2);
  expect(plan.expectedDurationMs).toBe(1000);
  expect(plan.audioMix?.args.join(' ')).toContain('volume=0.250');
  expect(plan.audioMix?.args.join(' ')).toContain('volume=0.500');
  expect(plan.args).toContain('mixed-audio.m4a');
  expect(() => planCpuProcessing({ operation: 'mix', source, soundtrack: source, originalVolume: 2, soundtrackVolume: 0.25 })).toThrow();
});
