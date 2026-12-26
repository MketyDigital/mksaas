/** Proposed versioned USD service tariff, in exact cents. A paid job is
 * charged for its approved duration, not inference wall time or frame padding.
 * The ten-second catalogue price is explicitly one cent above two five-second clips.
 * This is a server-owned catalogue, never a client-supplied monetary value. */
export function studioVideoOutputMinor(durationMs: number, resolution: '720p' | '1080p'): bigint {
  if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 30000 ||
      (resolution !== '720p' && resolution !== '1080p')) throw new Error('Invalid video tariff input.');
  const fiveSeconds = resolution === '720p' ? 59n : 89n;
  const scaled = (BigInt(durationMs) * fiveSeconds + 4999n) / 5000n;
  if (durationMs === 10000) return fiveSeconds * 2n + 1n;
  return scaled < fiveSeconds ? fiveSeconds : scaled;
}
