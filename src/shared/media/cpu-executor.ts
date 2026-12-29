import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { planCpuProcessing } from './cpu-processing';
import { STUDIO_MULTIPART_ANALYSIS_BYTES } from './studio-analysis-limits';
import { stageStudioExportFile, type StudioExportBlockStager } from './studio-export-staging';
import { type StudioProbeBlockReader, withStudioSeekableProbe } from './studio-seekable-probe';
import { STUDIO_EXPORT_PLAN_BYTES } from '../infrastructure/studio-large-media-plan';

type Source = ReturnType<typeof planCpuProcessing>['sources'][number];
type Options = {
  /** Trusted worker configuration, never request fields. */
  ffmpeg: string;
  ffprobe: string;
  authorize(source: Source): Promise<void>;
  readSource(source: Source, signal: AbortSignal): Promise<Uint8Array>;
  signal: AbortSignal;
};
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function run(binary: string, args: string[], cwd: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (!binary.startsWith('/')) throw new Error('Absolute worker binary required.');
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { cwd, shell: false, stdio: 'pipe',
      env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
    child.stdin.on('error', () => {});
    child.stdin.end();
    const chunks: Buffer[] = [];
    let size = 0, failed = false;
    const stop = () => { failed = true; child.kill('SIGKILL'); };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256000) stop(); else chunks.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 256000) stop(); });
    child.once('error', () => { signal.removeEventListener('abort', stop); reject(new Error('Media worker process unavailable.')); });
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (failed || code !== 0) reject(new Error('Media worker execution failed.'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}
function isAudio(source: Source) {
  return 'contentType' in source && source.contentType === 'audio/wav';
}
function inputPath(index: number, source: Source) {
  return join('input-' + index + (isAudio(source) ? '.wav' : '.mp4'));
}
function verifyAudioProbe(text: string, expectedDuration: number) {
  const data = JSON.parse(text) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string }> };
  const duration = Number(data.format?.duration) * 1000;
  const audio = data.streams?.filter((stream) => stream.codec_type === 'audio') ?? [];
  if (!Number.isFinite(duration) || Math.abs(duration - expectedDuration) > 150 ||
      audio.length !== 1 || !audio[0]?.codec_name?.startsWith('pcm_') ||
      data.streams?.some((stream) => stream.codec_type === 'video')) throw new Error('Audio probe validation failed.');
}
function verifyProbe(text: string, expectedDuration: number, requireAudio = false) {
  const data = JSON.parse(text) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number }> };
  const duration = Number(data.format?.duration) * 1000;
  const videos = data.streams?.filter((s) => s.codec_type === 'video') ?? [];
  if (!Number.isFinite(duration) || Math.abs(duration - expectedDuration) > 150 ||
      videos.length !== 1 || !videos[0]?.width || !videos[0].height ||
      videos[0].width > 3840 || videos[0].height > 2160 ||
      (requireAudio && data.streams?.filter((stream) => stream.codec_type === 'audio').length !== 1)) throw new Error('Media probe validation failed.');
}

/** Inspect stored, digest-verified source bytes using a fixed local demuxer.
 * This supplies duration and audio/video preset from media itself rather than
 * trusting customer fields. Run only in the isolated CPU worker.
 */
export async function probeCpuMedia(rawBytes: Uint8Array, options: {
  ffprobe: string;
  contentType: 'video/mp4' | 'audio/wav';
  signal: AbortSignal;
}) {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.byteLength < 1 || rawBytes.byteLength > 24_000_000) {
    throw new Error('Media probe input size failed.');
  }
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(30_000)]);
  const audioOnly = options.contentType === 'audio/wav';
  const inputName = audioOnly ? 'source.wav' : 'source.mp4';
  const dir = await mkdtemp(join(tmpdir(), 'mkety-probe-'));
  try {
    signal.throwIfAborted();
    await writeFile(join(dir, inputName), new Uint8Array(rawBytes), { flag: 'wx', mode: 0o600 });
    return await inspectCpuFile(dir, inputName, options, signal, audioOnly);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export async function probeSeekableStudioVideo(input: {
  byteLength: number;
  readVerifiedBlock: StudioProbeBlockReader;
  signal: AbortSignal;
}, ffprobe: string) {
  const dir = await mkdtemp(join(tmpdir(), 'mkety-seek-probe-'));
  try {
    return await withStudioSeekableProbe(input, (url, signal) =>
      inspectCpuFile(dir, url, { ffprobe }, signal, false, true));
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function inspectCpuFile(dir: string, inputName: string, options: { ffprobe: string }, signal: AbortSignal, audioOnly: boolean, seekable = false) {
    const output = await run(options.ffprobe, [
      '-v', 'error', '-protocol_whitelist', seekable ? 'http,tcp' : 'file', '-f', audioOnly ? 'wav' : 'mov',
      ...(seekable ? ['-seekable', '1', '-short_seek_size', '0', '-enable_drefs', '0', '-use_absolute_path', '0',
        '-max_alloc', '33554432', '-probesize', '4000000', '-analyzeduration', '2000000'] : []),
      '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height',
      '-of', 'json', inputName,
    ], dir, signal);
    const data = JSON.parse(output) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }>;
    };
    const duration = Number(data.format?.duration) * 1000;
    const streams = data.streams ?? [];
    const validDuration = Number.isFinite(duration) && duration > 0 && duration <= 1_800_000;
    if (!validDuration) throw new Error('Media probe duration failed.');
    if (audioOnly) {
      const audio = streams.filter((stream) => stream.codec_type === 'audio');
      if (audio.length !== 1 || !audio[0]?.codec_name?.startsWith('pcm_') ||
          streams.some((stream) => stream.codec_type !== 'audio')) throw new Error('Audio probe validation failed.');
      return { durationMs: Math.round(duration), preset: 'standard-audio' as const, version: 'cpu-probe-v1' };
    }
    const video = streams.filter((stream) => stream.codec_type === 'video');
    if (video.length !== 1 || !video[0]?.width || !video[0].height ||
        video[0].width > 3840 || video[0].height > 2160 ||
        streams.some((stream) => stream.codec_type !== 'video' && stream.codec_type !== 'audio')) {
      throw new Error('Video probe validation failed.');
    }
    return { durationMs: Math.round(duration), preset: 'standard-video' as const, version: 'cpu-probe-v1' };

}

/** Large Studio video inspection uses a private bounded spool, never a
 * full-size in-memory buffer. The caller must authorize the exact revision
 * before opening its verified stream and again before persisting the result.
 */
export async function probeStudioVideoStream(stream: ReadableStream<Uint8Array>, expected: { byteLength: number; sha256: string },
  options: { ffprobe: string; signal: AbortSignal }) {
  if (process.env.MKETY_STUDIO_LARGE_ANALYSIS_ENABLED !== 'true' ||
      !Number.isSafeInteger(expected.byteLength) || expected.byteLength <= 24_000_000 ||
      expected.byteLength > STUDIO_MULTIPART_ANALYSIS_BYTES || !/^[a-f0-9]{64}$/.test(expected.sha256)) {
    await stream.cancel().catch(() => {});
    throw new Error('Large Studio probe unavailable.');
  }
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]);
  const dir = await mkdtemp(join(tmpdir(), 'mkety-large-probe-'));
  const reader = stream.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const { open } = await import('node:fs/promises');
    const file = await open(join(dir, 'source.mp4'), 'wx', 0o600);
    const digest = createHash('sha256');
    let length = 0;
    try {
      while (true) {
        signal.throwIfAborted();
        const part = await reader.read();
        if (part.done) break;
        length += part.value.byteLength;
        if (length > expected.byteLength) throw new Error('Large Studio probe exceeds reservation.');
        digest.update(part.value);
        await file.writeFile(part.value);
      }
    } finally { await file.close(); }
    signal.throwIfAborted();
    if (length !== expected.byteLength || digest.digest('hex') !== expected.sha256) throw new Error('Large Studio probe integrity mismatch.');
    return await inspectCpuFile(dir, 'source.mp4', options, signal, false);
  } finally {
    signal.removeEventListener('abort', stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    await rm(dir, { recursive: true, force: true });
  }
}

/** Isolated CPU worker only. Deployment must enforce OS-level network,
 * memory, CPU, disk and process limits independently of this module. */
export async function executeCpuProcessing(raw: unknown, options: Options) {
  const plan = planCpuProcessing(raw);
  return renderCpuFile(plan, options, { root: tmpdir(), maxBytes: plan.maxOutputBytes, allowExact: false },
    async (path, signal, authorize) => {
      const bytes = await readFile(path);
      if (plan.output === 'output.png' && !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        throw new Error('Invalid thumbnail.');
      }
      await authorize();
      signal.throwIfAborted();
      return { bytes, sha256: hash(bytes), contentType: plan.output === 'output.png' ? 'image/png' : 'video/mp4',
        durationMs: plan.expectedDurationMs, version: plan.version, compute: plan.compute };
    });
}

/** The caller owns a fenced, hard-quota scratch lease sized for inputs,
 * intermediates and encoder overhead, and aborts the job if it is lost. */
export async function executeStudioExport(raw: unknown, options: Options & {
  scratchLease: { root: string; maxOutputBytes: number; assertCurrent(signal: AbortSignal): Promise<void> };
  stageBlock: StudioExportBlockStager;
}) {
  const plan = planCpuProcessing(raw);
  const lease = options.scratchLease;
  if (process.env.MKETY_STUDIO_LARGE_EXPORT_ENABLED !== 'true' || plan.output !== 'output.mp4' ||
      !Number.isSafeInteger(lease.maxOutputBytes) || lease.maxOutputBytes < 1 || lease.maxOutputBytes > STUDIO_EXPORT_PLAN_BYTES) {
    throw new Error('Large Studio export unavailable.');
  }
  options.signal.throwIfAborted();
  await lease.assertCurrent(options.signal);
  options.signal.throwIfAborted();
  return renderCpuFile(plan, options, {
    root: lease.root, maxBytes: lease.maxOutputBytes, allowExact: true,
    assertScratchCurrent: (signal) => lease.assertCurrent(signal),
  },
    async (path, signal, authorize) => stageStudioExportFile({
      path, signal, maxBytes: lease.maxOutputBytes, stageBlock: options.stageBlock,
      authorize: async () => {
        await lease.assertCurrent(signal);
        await authorize();
      },
    }));
}

async function renderCpuFile<Result>(plan: ReturnType<typeof planCpuProcessing>, options: Options,
  output: { root: string; maxBytes: number; allowExact: boolean; assertScratchCurrent?(signal: AbortSignal): Promise<void> },
  consume: (path: string, signal: AbortSignal, authorize: () => Promise<void>) => Promise<Result>) {
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(plan.timeoutMs)]);
  const assertScratchCurrent = async () => {
    await output.assertScratchCurrent?.(signal);
    signal.throwIfAborted();
  };
  const dir = await mkdtemp(join(output.root, 'mkety-cpu-'));
  try {
    let total = 0;
    for (const [index, source] of plan.sources.entries()) {
      signal.throwIfAborted();
      await options.authorize(source);
      const bytes = await options.readSource(source, signal);
      total += bytes.byteLength;
      if (!bytes.byteLength || total > 128000000 || hash(bytes) !== source.sha256) throw new Error('Media source integrity or size failed.');
      if (output.assertScratchCurrent) await assertScratchCurrent();
      await writeFile(join(dir, inputPath(index, source)), bytes, { flag: 'wx', mode: 0o600 });
      const probe = await run(options.ffprobe, plan.probes[index]!, dir, signal);
      if (isAudio(source)) verifyAudioProbe(probe, source.durationMs);
      else verifyProbe(probe, source.durationMs);
    }
    for (const source of plan.sources) await options.authorize(source);
    if (plan.audioMix) {
      if (output.assertScratchCurrent) await assertScratchCurrent();
      const mix = plan.audioMix;
      try {
        await run(options.ffmpeg, [...mix.args, '-fs', String(mix.maxBytes), mix.output], dir, signal);
        const intermediate = await stat(join(dir, mix.output));
        if (!intermediate.isFile() || intermediate.size < 1 || intermediate.size >= mix.maxBytes) throw new Error('Invalid intermediate.');
        const probe = JSON.parse(await run(options.ffprobe, ['-v', 'error', '-protocol_whitelist', 'file',
          '-f', 'mov', '-show_entries', 'format=duration:stream=codec_type,codec_name', '-of', 'json', mix.output], dir, signal)) as {
          format?: { duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string }>;
        };
        const duration = Number(probe.format?.duration) * 1000;
        if (!Number.isFinite(duration) || Math.abs(duration - plan.expectedDurationMs) > 150 ||
            probe.streams?.length !== 1 || probe.streams[0]?.codec_type !== 'audio' || probe.streams[0]?.codec_name !== 'aac') {
          throw new Error('Invalid intermediate.');
        }
      } catch { throw new Error('Media audio mixing stage failed.'); }
    }
    if (output.assertScratchCurrent) await assertScratchCurrent();
    const exclusiveLimit = output.maxBytes + (output.allowExact ? 1 : 0);
    try {
      await run(options.ffmpeg, [...plan.args.slice(0, -1), '-fs', String(exclusiveLimit), plan.output], dir, signal);
    } catch { throw new Error('Media output encoding stage failed.'); }
    const path = join(dir, plan.output);
    const metadata = await stat(path);
    if (!metadata.isFile() || metadata.size < 1 || metadata.size >= exclusiveLimit) throw new Error('Media output size failed.');
    if (plan.output === 'output.mp4') {
      verifyProbe(await run(options.ffprobe, ['-v','error','-protocol_whitelist','file','-show_entries','format=duration:stream=codec_type,width,height','-of','json',plan.output], dir, signal), plan.expectedDurationMs, Boolean(plan.audioMix));
    }
    return await consume(path, signal, async () => {
      for (const source of plan.sources) await options.authorize(source);
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
