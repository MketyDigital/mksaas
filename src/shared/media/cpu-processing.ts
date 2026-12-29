import { z } from 'zod';

const duration = z.number().int().positive().max(1_800_000);
const dimensions = z.enum(['720p', '1080p']);
const source = z.strictObject({
  artifactId: z.uuid(), revisionId: z.uuid(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  rightsDecisionId: z.uuid(), durationMs: duration,
});
const soundtrack = z.union([source, source.extend({ contentType: z.literal('audio/wav') })]);
export const cpuProcessingSchema = z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('trim'), source, startMs: z.number().int().nonnegative(), endMs: duration }),
  z.strictObject({ operation: z.literal('resize'), source, resolution: dimensions }),
  z.strictObject({ operation: z.literal('compress'), source, quality: z.enum(['standard', 'compact']) }),
  z.strictObject({ operation: z.literal('thumbnail'), source, atMs: z.number().int().nonnegative() }),
  z.strictObject({ operation: z.literal('mix'), source, soundtrack, originalVolume: z.number().min(0).max(1), soundtrackVolume: z.number().min(0).max(1) }),
  z.strictObject({ operation: z.literal('join'), sources: z.array(source).min(2).max(8) }),
]);
export type CpuProcessingRequest = z.infer<typeof cpuProcessingSchema>;
const seconds = (ms: number) => (ms / 1000).toFixed(3);
const common = ['-nostdin', '-hide_banner', '-v', 'error', '-n'];
const isAudio = (item: z.infer<typeof source> | z.infer<typeof soundtrack>) => 'contentType' in item && item.contentType === 'audio/wav';
const inputPath = (index: number, item: z.infer<typeof source> | z.infer<typeof soundtrack>) => 'input-' + index + (isAudio(item) ? '.wav' : '.mp4');
const input = (index: number, item: z.infer<typeof source> | z.infer<typeof soundtrack>) => [
  '-protocol_whitelist', 'file', '-f', isAudio(item) ? 'wav' : 'mov', '-i', inputPath(index, item),
];
const encode = ['-map_metadata', '-1', '-map_chapters', '-1', '-threads', '2', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'];

/** Pure CPU worker plan. Paths are fixed worker-owned names, never customer
 * paths or URLs. Execute only in an isolated, quota-limited worker after
 * resolving source bytes, digest and rights. Never invoke a shell. */
export function planCpuProcessing(raw: unknown) {
  const request = cpuProcessingSchema.parse(raw);
  const sources = request.operation === 'join' ? request.sources : request.operation === 'mix' ? [request.source, request.soundtrack] : [request.source];
  const total = sources.reduce((sum, item) => sum + item.durationMs, 0);
  if (total > 1_800_000) throw new Error('CPU processing duration limit exceeded.');
  const probes = sources.map((item, index) => ['-v', 'error', '-protocol_whitelist', 'file',
    '-f', isAudio(item) ? 'wav' : 'mov', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height',
    '-of', 'json', inputPath(index, item)]);
  const prefix = [...common, ...sources.flatMap((item, index) => input(index, item))];
  let args: string[], output = 'output.mp4', expectedDurationMs = total;
  let audioMix: { args: string[]; output: string; maxBytes: number } | undefined;
  switch (request.operation) {
    case 'trim':
      if (request.startMs >= request.endMs || request.endMs > request.source.durationMs) throw new Error('Invalid trim interval.');
      expectedDurationMs = request.endMs - request.startMs;
      args = [...prefix, '-ss', seconds(request.startMs), '-t', seconds(expectedDurationMs), '-map', '0:v:0', '-map', '0:a:0?', ...encode, output];
      break;
    case 'resize': {
      const [w,h] = request.resolution === '720p' ? [1280,720] : [1920,1080];
      args = [...prefix, '-map', '0:v:0', '-map', '0:a:0?', '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`, ...encode, output];
      break;
    }
    case 'compress':
      args = [...prefix, '-map', '0:v:0', '-map', '0:a:0?', ...encode, '-crf', request.quality === 'compact' ? '30' : '23', output];
      break;
    case 'thumbnail':
      if (request.atMs >= request.source.durationMs) throw new Error('Thumbnail falls outside source.');
      output = 'output.png'; expectedDurationMs = 0;
      args = [...prefix, '-ss', seconds(request.atMs), '-map', '0:v:0', '-frames:v', '1', '-threads', '2', '-vf', 'scale=640:360:force_original_aspect_ratio=decrease', output];
      break;
    case 'mix': {
      expectedDurationMs = request.source.durationMs;
      const original = request.originalVolume.toFixed(3);
      const soundtrack = request.soundtrackVolume.toFixed(3);
      const targetDuration = seconds(expectedDurationMs);
      // Trim each finite source before mixing; pad the single mixed output only.
      // Avoid two separately padded streams competing at the mixer EOF.
      const filter = '[0:a:0]volume=' + original + ',atrim=duration=' + targetDuration +
        ',asetpts=PTS-STARTPTS[a];[1:a:0]volume=' + soundtrack +
        ',atrim=duration=' + targetDuration +
        ',asetpts=PTS-STARTPTS[b];[a][b]amix=inputs=2:duration=longest:normalize=0,' +
        'alimiter=limit=0.95,apad=whole_dur=' + targetDuration +
        ',atrim=duration=' + targetDuration + ',asetpts=PTS-STARTPTS[out]';
      // Separate audio filtering from video encoding/mux scheduling. The
      // intermediate is finite, private, size-checked, and shares the job timeout.
      audioMix = {
        args: [...common, ...sources.flatMap((item, index) => ['-vn', ...input(index, item)]),
          '-filter_complex_threads', '1', '-filter_complex', filter, '-map', '[out]', '-t', targetDuration,
          '-map_metadata', '-1', '-map_chapters', '-1', '-threads', '2', '-c:a', 'aac', '-b:a', '128k'],
        output: 'mixed-audio.m4a', maxBytes: 32_000_000,
      };
      args = [...common, '-an', ...input(0, request.source), '-protocol_whitelist', 'file', '-f', 'mov', '-i', audioMix.output,
        '-map', '0:v:0', '-map', '1:a:0', '-t', targetDuration,
        ...encode.map((value, index) => encode[index - 1] === '-c:a' ? 'copy' : value), output];
      break;
    }
    case 'join': {
      // First slice is explicitly video-only; audio mixing is a separate plan.
      const filters = sources.map((_, index) => `[${index}:v:0]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,setpts=PTS-STARTPTS[v${index}]`);
      const concat = sources.map((_, index) => `[v${index}]`).join('') + `concat=n=${sources.length}:v=1:a=0[out]`;
      args = [...prefix, '-filter_complex', [...filters, concat].join(';'), '-map', '[out]', '-an', ...encode, output];
      break;
    }
  }
  return { version: 'cpu-processing-v1', compute: 'cpu' as const, sources, probes, args, ...(audioMix ? { audioMix } : {}), output, expectedDurationMs, maxOutputBytes: 24_000_000, timeoutMs: 300_000 };
}
