import { renderSvgScenes } from './svg-render';

const request = { scope: { product: 'studio', tenantId: 'tenant', projectId: 'project' }, template: 'match-story',
  durationMs: 1000, scenes: [{ startMs: 0, endMs: 1000, graphic: 'scoreboard', factIds: ['score'] }] };
it('renders deterministic graphics using only approved escaped facts', () => {
  const facts = [{ id: 'score', label: 'Score', value: '<script>alert(1)</script>' }];
  const result = renderSvgScenes(request, facts);
  expect(result).toEqual(renderSvgScenes(request, facts));
  expect(result[0]?.svg).toContain('&lt;script&gt;');
  expect(result[0]?.svg).not.toContain('<script>');
  expect(() => renderSvgScenes(request, [])).toThrow('fact unavailable');
});
