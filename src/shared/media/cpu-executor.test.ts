/** @jest-environment node */
import { executeCpuProcessing } from './cpu-executor';

it('rejects mismatched source bytes before starting a process', async () => {
  const source = { artifactId: '00000000-0000-4000-8000-000000000001', revisionId: '00000000-0000-4000-8000-000000000002',
    rightsDecisionId: '00000000-0000-4000-8000-000000000003', sha256: 'a'.repeat(64), durationMs: 1000 };
  const authorize = jest.fn(async () => {});
  await expect(executeCpuProcessing({ operation: 'thumbnail', source, atMs: 0 }, {
    ffmpeg: '/missing', ffprobe: '/missing', authorize, readSource: async () => new Uint8Array([1,2,3]), signal: new AbortController().signal,
  })).rejects.toThrow('integrity');
  expect(authorize).toHaveBeenCalledWith(source);
});
