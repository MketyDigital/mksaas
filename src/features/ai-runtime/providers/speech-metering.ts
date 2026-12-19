import type { CapabilityUsage } from './capability-contracts';

/** Narrow documented standard neural speech profile: plain printable ASCII,
 * no XML markup, entity or ambiguous Unicode/whitespace accounting. */
export function standardSpeechCharacters(text: string) {
  if (!/^[A-Za-z0-9 .,!?;:'"()\-]+$/.test(text) || !text.trim() || text.length > 2000) {
    throw new Error('Text exceeds approved standard speech profile.');
  }
  return text.length;
}

/** Canonical whole-second mono PCM WAV; reject ambiguous duration/rounding. */
export function wholeSecondPcmWav(bytes: ArrayBuffer) {
  if (bytes.byteLength < 44) throw new Error('Approved PCM WAV unavailable.');
  const view = new DataView(bytes);
  const ascii = (offset: number) => String.fromCharCode(...new Uint8Array(bytes, offset, 4));
  const sampleRate = view.getUint32(24, true), dataBytes = view.getUint32(40, true);
  if (ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE' || ascii(12) !== 'fmt ' || ascii(36) !== 'data' ||
    view.getUint32(4, true) !== bytes.byteLength - 8 || view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1 ||
    ![16000, 24000, 48000].includes(sampleRate) || view.getUint32(28, true) !== sampleRate * 2 ||
    view.getUint16(32, true) !== 2 || view.getUint16(34, true) !== 16 ||
    dataBytes !== bytes.byteLength - 44 || dataBytes % (sampleRate * 2) !== 0) {
    throw new Error('Approved whole-second mono PCM WAV unavailable.');
  }
  const seconds = dataBytes / (sampleRate * 2);
  if (seconds < 1 || seconds > 120) throw new Error('Approved audio duration unavailable.');
  return seconds;
}
export function measuredSpeechDuration(seconds: number, providerMilliseconds: number): CapabilityUsage {
  return Number.isSafeInteger(seconds) && seconds > 0 && providerMilliseconds === seconds * 1000
    ? { status: 'reported', units: [{ meter: 'audio-seconds', quantity: String(seconds) }] }
    : { status: 'unknown' };
}
