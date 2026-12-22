import { createCaptionTrack } from './captions';

it('escapes cue markup and produces canonical timestamped WebVTT', () => {
  expect(createCaptionTrack([{ startMs: 1200, endMs: 2300, text: '<b>Hello</b>' }], 3000))
    .toBe('WEBVTT\n\n00:00:01.200 --> 00:00:02.300\n&lt;b&gt;Hello&lt;/b&gt;\n');
  expect(() => createCaptionTrack([{ startMs: 0, endMs: 4000, text: 'bad' }], 3000)).toThrow('interval');
});
