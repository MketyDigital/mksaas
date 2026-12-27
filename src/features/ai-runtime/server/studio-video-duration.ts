/** Matches the pinned LTX runner's 8n+1 temporal grid at 24 fps.
 * Reject rather than silently stretch a clip outside the 50 ms tolerance. */
export function supportedStudioVideoDuration(durationMs: number): boolean {
  if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 30000) return false;
  const frames = 8 * Math.round((durationMs * 24 / 1000 - 1) / 8) + 1;
  return Math.abs(frames * 1000 / 24 - durationMs) <= 50;
}
