/** Offline fixture only. Run with node --import tsx scripts/studio-cpu-smoke.ts. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { studioLargeMediaBlock } from '../src/shared/infrastructure/studio-large-media-plan';
import { executeCpuProcessing, probeCpuMedia, probeSeekableStudioVideo } from '../src/shared/media/cpu-executor';
import type { CpuProcessingRequest } from '../src/shared/media/cpu-processing';

const ffmpeg = '/usr/bin/ffmpeg';
const ffprobe = '/usr/bin/ffprobe';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function checkSeekableProbe() {
  const dir = await mkdtemp(join(tmpdir(), 'mkety-probe-fixture-'));
  try {
    const path = join(dir, 'source.mp4');
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24',
      '-t', '1', '-c:v', 'libx264', '-threads', '2', path], { timeout: 15000 });
    const file = await readFile(path);
    const expected = await probeCpuMedia(file, {
      ffprobe, contentType: 'video/mp4', signal: AbortSignal.timeout(30000),
    });
    const probeFixture = (bytes: Uint8Array) => probeSeekableStudioVideo({
      byteLength: bytes.length, signal: AbortSignal.timeout(30000),
      readVerifiedBlock: async () => bytes,
    }, ffprobe);
    const fastStart = join(dir, 'fast-start.mp4');
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-i', path, '-c', 'copy', '-movflags', '+faststart', fastStart],
      { timeout: 15000 });
    assert.deepEqual(await probeFixture(await readFile(fastStart)), expected);
    await assert.rejects(probeFixture(Buffer.alloc(4096)), /Media worker execution failed/);
    await assert.rejects(probeSeekableStudioVideo({
      byteLength: file.length, signal: AbortSignal.timeout(30000),
      async readVerifiedBlock() { throw new Error('Fixture access revoked.'); },
    }, ffprobe));

    let moov = 0;
    while (moov + 8 <= file.length && file.toString('ascii', moov + 4, moov + 8) !== 'moov') {
      const size = file.readUInt32BE(moov);
      assert.ok(size >= 8);
      moov += size;
    }
    assert.ok(moov > 0 && moov + 8 < file.length);
    assert.equal(moov + file.readUInt32BE(moov), file.length);
    // Move only the movie metadata after a large free box. Sample offsets stay valid.
    const tail = 5_000_000_000;
    const free = Buffer.alloc(16);
    free.writeUInt32BE(1);
    free.write('free', 4, 'ascii');
    free.writeBigUInt64BE(BigInt(tail - moov), 8);
    const head = Buffer.concat([file.subarray(0, moov), free]);
    const byteLength = tail + file.length - moov;
    const reads: number[] = [];
    const result = await probeSeekableStudioVideo({ byteLength, signal: AbortSignal.timeout(30000),
      async readVerifiedBlock(index) {
        const { offset, length } = studioLargeMediaBlock(byteLength, index);
        reads.push(offset);
        const block = Buffer.alloc(length);
        if (offset === 0) head.copy(block);
        if (offset <= tail && tail < offset + length) file.copy(block, tail - offset, moov);
        return block;
      },
    }, ffprobe);
    assert.deepEqual(result, expected);
    assert.ok(reads.includes(tail));
    assert.ok(reads.length <= 8);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function smoke() {
  await checkSeekableProbe();
  const bytes = execFileSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-threads', '2',
    '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
  ], { timeout: 15000 });
  const probedVideo = await probeCpuMedia(new Uint8Array(bytes), {
    ffprobe, contentType: 'video/mp4', signal: AbortSignal.timeout(30000),
  });
  assert.equal(probedVideo.preset, 'standard-video');
  assert.ok(probedVideo.durationMs >= 900 && probedVideo.durationMs <= 1100);
  const source = { artifactId: randomUUID(), revisionId: randomUUID(), rightsDecisionId: randomUUID(),
    sha256: sha256(bytes), durationMs: 1000 };
  const soundtrackBytes = execFileSync(ffmpeg, [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660', '-t', '1',
    '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], { timeout: 15000 });
  // A pipe cannot seek back to finalize WAV lengths. Repair the RIFF and
  // data chunk sizes before treating this fixture as a seekable source.
  soundtrackBytes.writeUInt32LE(soundtrackBytes.length - 8, 4);
  let chunkOffset = 12;
  while (chunkOffset + 8 <= soundtrackBytes.length) {
    const chunkId = soundtrackBytes.toString('ascii', chunkOffset, chunkOffset + 4);
    const chunkSize = soundtrackBytes.readUInt32LE(chunkOffset + 4);
    if (chunkId === 'data') {
      soundtrackBytes.writeUInt32LE(soundtrackBytes.length - chunkOffset - 8, chunkOffset + 4);
      break;
    }
    chunkOffset += 8 + chunkSize + (chunkSize % 2);
  }
  assert.ok(chunkOffset + 8 <= soundtrackBytes.length);
  const probedAudio = await probeCpuMedia(new Uint8Array(soundtrackBytes), {
    ffprobe, contentType: 'audio/wav', signal: AbortSignal.timeout(30000),
  });
  assert.equal(probedAudio.preset, 'standard-audio');
  assert.ok(probedAudio.durationMs >= 900 && probedAudio.durationMs <= 1100);
  const soundtrack = { artifactId: randomUUID(), revisionId: randomUUID(), rightsDecisionId: randomUUID(),
    sha256: sha256(soundtrackBytes), durationMs: 1000, contentType: 'audio/wav' as const };
  const cases: CpuProcessingRequest[] = [
    { operation: 'thumbnail', source, atMs: 250 },
    { operation: 'trim', source, startMs: 125, endMs: 875 },
    { operation: 'resize', source, resolution: '720p' },
    { operation: 'compress', source, quality: 'compact' },
    { operation: 'mix', source, soundtrack, originalVolume: 0.4, soundtrackVolume: 0.3 },
    { operation: 'join', sources: [source, source] },
  ];
  for (const plan of cases) {
    console.log('starting', plan.operation);
    const expectedSources = plan.operation === 'join' ? plan.sources : plan.operation === 'mix' ? [plan.source, plan.soundtrack] : [plan.source];
    const checks = new Map<string, number>();
    const result = await executeCpuProcessing(plan, {
      ffmpeg, ffprobe, signal: AbortSignal.timeout(30000),
      authorize: async (item) => {
        assert(expectedSources.some((expected) => expected.artifactId === item.artifactId && expected.sha256 === item.sha256));
        checks.set(item.artifactId, (checks.get(item.artifactId) ?? 0) + 1);
      },
      readSource: async (item) => item.artifactId === soundtrack.artifactId ? soundtrackBytes : bytes,
    });
    assert.equal([...checks.values()].reduce((sum, count) => sum + count, 0), plan.operation === 'mix' || plan.operation === 'join' ? 6 : 3);
    assert.equal(result.sha256, sha256(result.bytes));
    assert.equal(result.contentType, plan.operation === 'thumbnail' ? 'image/png' : 'video/mp4');
    const info = JSON.parse(execFileSync(ffprobe, [
      '-v', 'error', '-count_frames', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', 'pipe:0',
    ], { input: result.bytes, timeout: 10000 }).toString()) as {
      streams: Array<{ codec_type: string; width?: number; height?: number }>;
    };
    const video = info.streams.filter((stream) => stream.codec_type === 'video');
    assert.equal(video.length, 1);
    if (plan.operation === 'resize') assert.deepEqual([video[0]?.width, video[0]?.height], [1280, 720]);
    assert.equal(info.streams.some((stream) => stream.codec_type === 'audio'),
      plan.operation !== 'thumbnail' && plan.operation !== 'join');
    console.log(plan.operation, result.contentType, result.durationMs, result.bytes.length);
  }
}

smoke().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
