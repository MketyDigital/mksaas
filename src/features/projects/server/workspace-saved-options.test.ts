import { savedTurnOptions } from './workspace-saved-options';

it('keeps historical text turns valid and disallows combining search and project tools', () => {
  expect(savedTurnOptions.parse({ nativeSearch: false, sources: [] })).toEqual({ nativeSearch: false, sources: [] });
  expect(savedTurnOptions.safeParse({ nativeSearch: true, projectTools: true }).success).toBe(false);
  expect(savedTurnOptions.parse({ projectTools: true }).projectTools).toBe(true);
});
