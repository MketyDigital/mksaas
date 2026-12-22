import { z } from 'zod';

import { renderRequestSchema } from './contracts';

const fact = z.strictObject({ id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,127}$/), label: z.string().min(1).max(80), value: z.string().min(1).max(120) });
const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** Deterministic static scene graphics; facts must be resolved by the
 * authorized editorial caller, never invented by the renderer. */
export function renderSvgScenes(raw: unknown, approvedFacts: unknown) {
  const request = renderRequestSchema.parse(raw);
  const facts = z.array(fact).max(4096).parse(approvedFacts);
  const map = new Map(facts.map((item) => [item.id, item]));
  if (map.size !== facts.length) throw new Error('Duplicate render fact.');
  return request.scenes.map((scene, index) => {
    if (scene.factIds.length > 8) throw new Error('Scene layout capacity exceeded.');
    const rows = scene.factIds.map((id) => {
      const item = map.get(id);
      if (!item) throw new Error('Approved render fact unavailable.');
      return item;
    });
    const body = rows.map((row, i) => '<text x="80" y="' + (160 + i * 60) + '" font-size="30" fill="#ffffff">' +
      escapeXml(row.label + ': ' + row.value) + '</text>').join('');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">' +
      '<rect width="1280" height="720" fill="#10243a"/><text x="80" y="80" fill="#ffffff" font-size="42">' +
      escapeXml(scene.graphic) + '</text>' + body + '</svg>';
    return { index, startMs: scene.startMs, endMs: scene.endMs, svg, factIds: scene.factIds };
  });
}
