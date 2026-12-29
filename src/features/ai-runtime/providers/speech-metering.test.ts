/** @jest-environment node */
import { measuredSpeechDuration, standardSpeechCharacters, wholeSecondPcmWav } from './speech-metering';
function wav(seconds: number) {
  const bytes = new ArrayBuffer(44 + seconds * 32000);
  const view = new DataView(bytes);
  const label = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  label(0, 'RIFF'); label(8, 'WAVE'); label(12, 'fmt '); label(36, 'data');
  view.setUint32(4, bytes.byteLength - 8, true); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  view.setUint32(40, bytes.byteLength - 44, true);
  return bytes;
}
it('counts only approved unambiguous characters and exact whole-second PCM duration', () => {
  expect(standardSpeechCharacters('Hello world!')).toBe(12);
  expect(() => standardSpeechCharacters('<speak>hello</speak>')).toThrow();
  expect(() => standardSpeechCharacters('你好')).toThrow();
  expect(wholeSecondPcmWav(wav(2))).toBe(2);
  expect(() => wholeSecondPcmWav(wav(1.5))).toThrow();
  expect(measuredSpeechDuration(2, 2000)).toEqual({ status: 'reported', units: [{ meter: 'audio-seconds', quantity: '2' }] });
  expect(measuredSpeechDuration(2, 1999)).toEqual({ status: 'unknown' });
});
