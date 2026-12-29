/** Convert local recording to a bounded whole-second mono PCM WAV. */
export function encodeWorkspaceDictation(samples: Float32Array, inputRate: number, maxSeconds: number) {
  if (!Number.isFinite(inputRate) || inputRate < 8000 || inputRate > 192000 ||
    !Number.isInteger(maxSeconds) || maxSeconds < 1 || maxSeconds > 120 || !samples.length) throw new Error('Unsupported recording.');
  const seconds = Math.ceil(samples.length / inputRate);
  if (seconds > maxSeconds) throw new Error('Recording exceeds approved duration.');
  const rate = 16000;
  const count = seconds * rate;
  const bytes = new ArrayBuffer(44 + count * 2);
  const view = new DataView(bytes);
  const write = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  write(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, count * 2, true);
  const usable = Math.min(count, Math.floor(samples.length * rate / inputRate));
  for (let i = 0; i < usable; i++) {
    const index = i * inputRate / rate;
    const low = Math.floor(index);
    const frac = index - low;
    const sample = (samples[low] ?? 0) * (1 - frac) + (samples[Math.min(low + 1, samples.length - 1)] ?? 0) * frac;
    const bounded = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
    view.setInt16(44 + i * 2, bounded < 0 ? bounded * 32768 : bounded * 32767, true);
  }
  return { bytes, seconds };
}
