import { supportedStudioVideoDuration } from './studio-video-duration';
it('accepts the catalogue durations but rejects unsupported temporal-grid requests', () => {
  for (const ms of [1000,5000,10000,15000,20000,30000]) expect(supportedStudioVideoDuration(ms)).toBe(true);
  for (const ms of [0,5150,7500,30001,NaN]) expect(supportedStudioVideoDuration(ms)).toBe(false);
});
