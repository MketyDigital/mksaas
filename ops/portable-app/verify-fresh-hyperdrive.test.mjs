import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspectFreshHyperdrive, verifyFreshHyperdrive } from './verify-fresh-hyperdrive.mjs';

const settings = { accountId: 'a'.repeat(32), configId: 'b'.repeat(32), token: 'fixture-token',
  originHost: 'db.example.invalid', originDatabase: 'mkety_fixture', originPort: 5432 };
const result = { id: settings.configId, caching: { disabled: true },
  origin: { host: settings.originHost, database: settings.originDatabase, scheme: 'postgres', port: 5432, password: 'fixture-secret' } };

test('accepts only the exact uncached PostgreSQL origin and emits booleans only', () => {
  assert.deepEqual(verifyFreshHyperdrive({ success: true, result }, settings),
    { verified: true, cachingDisabled: true, originMatched: true });
  for (const invalid of [
    { ...result, id: 'c'.repeat(32) },
    { ...result, caching: { disabled: false } },
    { ...result, caching: {} },
    { ...result, origin: { ...result.origin, host: 'secondary.example.invalid' } },
    { ...result, origin: { ...result.origin, database: 'other' } },
    { ...result, origin: { ...result.origin, port: 6432 } },
    { ...result, origin: { ...result.origin, scheme: 'mysql' } },
  ]) assert.throws(() => verifyFreshHyperdrive({ success: true, result: invalid }, settings), /not verified/);
  assert.throws(() => verifyFreshHyperdrive({ success: false, result }, settings), /not verified/);
});

test('uses one read-only fixed endpoint, rejects failures without disclosing API body', async () => {
  let calls = 0;
  const checked = await inspectFreshHyperdrive(settings, async (url, init) => {
    calls++;
    assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + settings.accountId + '/hyperdrive/configs/' + settings.configId);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer fixture-token');
    return Response.json({ success: true, result });
  });
  assert.equal(calls, 1);
  assert.equal(checked.verified, true);
  await assert.rejects(inspectFreshHyperdrive(settings, async () => new Response('fixture-secret', { status: 403 })),
    { message: 'Hyperdrive fresh-read configuration not verified.' });
  await assert.rejects(inspectFreshHyperdrive({ ...settings, configId: '../other' }, async () => {
    assert.fail('must not fetch invalid config');
  }), /not verified/);
});
