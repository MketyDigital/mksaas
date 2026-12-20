/** @jest-environment node */
import { wholeSecondPcmWav } from '@/features/ai-runtime/providers/speech-metering';

import { encodeWorkspaceDictation } from './workspace-dictation-pcm';

it('encodes bounded whole-second mono PCM and rejects excessive recording duration', () => {
  const { bytes, seconds } = encodeWorkspaceDictation(new Float32Array(24001).fill(0.25), 24000, 2);
  expect(seconds).toBe(2);
  expect(wholeSecondPcmWav(bytes)).toBe(2);
  expect(() => encodeWorkspaceDictation(new Float32Array(24001), 24000, 1)).toThrow('duration');
});
