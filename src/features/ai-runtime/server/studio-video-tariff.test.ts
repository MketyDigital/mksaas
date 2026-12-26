import { studioVideoOutputMinor } from './studio-video-tariff';

it('uses exact catalogue cents and a five-second minimum', () => {
  expect(studioVideoOutputMinor(5000, '720p')).toBe(59n);
  expect(studioVideoOutputMinor(5000, '1080p')).toBe(89n);
  expect(studioVideoOutputMinor(10000, '720p')).toBe(119n);
  expect(studioVideoOutputMinor(10000, '1080p')).toBe(179n);
  expect(studioVideoOutputMinor(30000, '720p')).toBe(354n);
  expect(studioVideoOutputMinor(30000, '1080p')).toBe(534n);
  expect(studioVideoOutputMinor(1000, '720p')).toBe(59n);
  expect(() => studioVideoOutputMinor(30001, '720p')).toThrow();
});
