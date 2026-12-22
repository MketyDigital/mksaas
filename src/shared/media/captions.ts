import { z } from 'zod';

const cue = z.strictObject({ startMs: z.number().int().nonnegative(), endMs: z.number().int().positive(),
  text: z.string().trim().min(1).max(1000) });
function time(ms: number) {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor(ms / 60000) % 60;
  const seconds = Math.floor(ms / 1000) % 60;
  return [hours, minutes, seconds].map((n) => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0');
}
/** Pure WebVTT derivative. No raw markup, file paths, or delivery grants. */
export function createCaptionTrack(raw: unknown, durationMs: number) {
  const duration = z.number().int().positive().max(1800000).parse(durationMs);
  const cues = z.array(cue).max(2000).parse(raw).sort((a,b) => a.startMs - b.startMs || a.endMs - b.endMs);
  let previousEnd = 0;
  const blocks = cues.map(({ startMs, endMs, text }) => {
    if (startMs < previousEnd || endMs <= startMs || endMs > duration) throw new Error('Invalid caption interval.');
    previousEnd = endMs;
    const safe = text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return time(startMs) + ' --> ' + time(endMs) + '\n' + safe;
  });
  const content = 'WEBVTT\n\n' + blocks.join('\n\n') + '\n';
  if (new TextEncoder().encode(content).byteLength > 1000000) throw new Error('Caption size exceeded.');
  return content;
}
