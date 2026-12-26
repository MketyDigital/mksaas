import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareStudioWorker, studioWorkerConfig } from './prepare-studio-worker.mjs';

const source = {
  name: 'mkety-platform', main: './index.js', compatibility_date: '2026-09-06',
  compatibility_flags: ['nodejs_compat'], assets: { directory: '../client', binding: 'ASSETS' },
  vars: { SECRET: 'fixture' }, routes: ['app.mkety.com/*'], queues: { producers: [{ binding: 'MAIN', queue: 'main' }] },
  hyperdrive: [{ binding: 'MKETY_DB', id: 'a'.repeat(32) }], ai: { binding: 'AI' },
};
const id = 'b'.repeat(32);

test('Studio package retains build assets and never inherits platform runtime bindings or routes', () => {
  const candidate = studioWorkerConfig(source, id);
  assert.equal(candidate.name, 'mkety-studio');
  assert.deepEqual(candidate.assets, source.assets);
  assert.deepEqual(candidate.hyperdrive, [{ binding: 'MKETY_DB', id }]);
  for (const key of ['queues', 'routes', 'ai', 'env']) assert.equal(Object.hasOwn(candidate, key), false);
  assert.equal(candidate.vars.SECRET, undefined);
  assert.equal(candidate.vars.MKETY_DEPLOYMENT_ROLE, 'studio');
  assert.equal(candidate.vars.MKETY_STUDIO_AUTH_ENABLED, 'false');
  assert.equal(candidate.workers_dev, false);
  assert.throws(() => studioWorkerConfig(source, 'invalid'));
  assert.throws(() => studioWorkerConfig({ ...source, name: 'mkety-studio' }, id));
});

test('generates a separate file beside the build without changing the original', () => {
  const directory = mkdtempSync(join(tmpdir(), 'mkety-studio-package-'));
  try {
    const server = join(directory, 'server');
    mkdirSync(server);
    const original = join(server, 'wrangler.json');
    const serialized = JSON.stringify(source);
    writeFileSync(original, serialized);
    writeFileSync(join(server, 'index.js'), 'export default {};');
    const output = prepareStudioWorker(directory, id);
    assert.equal(output, join(server, 'wrangler.studio.json'));
    assert.equal(readFileSync(original, 'utf8'), serialized);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).name, 'mkety-studio');
    assert.throws(() => prepareStudioWorker(directory, id));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
