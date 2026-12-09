// One-release guard: public product copy only. No DB, secret, route, trigger,
// app-host or standalone product writes. PR runs are read-only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const worker = 'mkety-platform';
const productionSource = 'a53176dc639daf222aaffe48f8486b3bbc5fc58b';
const productionCodeVersion = '77dd0138-474c-4433-86e6-5d5c631880e6';
const productionRun = '47633104266';
const allowed = new Set([
  '.github/workflows/mkety-mail-isolated-test-routing.yml',
  'customer-apps/assist/src/index.ts',
  '.github/workflows/mkety-public-candidate-deploy.yml',
  '.github/workflows/mkety-public-production-cutover.yml',
  '.github/workflows/mkety-public-copy-scoped-release.yml',
  'scripts/release-public-copy.mjs',
  'src/app/(public)/mail/page.test.tsx',
  'src/app/(public)/mail/page.tsx',
  'src/app/llms.txt/route.ts',
  'src/app/lms/page.tsx',
  'src/features/platform-content/components/public/MketyHomePage.tsx',
  'src/features/platform-content/public-routes.ts',
  'src/features/public-assistant/server/knowledge.ts',
  'src/features/public-assistant/server/runtime.ts',
  'src/features/public-assistant/server/support.test.ts',
  'src/features/public-assistant/server/support.ts',
  'src/features/public-assistant/server/tools.test.ts',
  'src/features/public-assistant/server/tools.ts',
]);
const env = process.env;
const snapshotFile = path.join(env.RUNNER_TEMP || '/tmp', 'mkety-public-copy-baseline.json');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const currentSha = () => git('rev-parse', 'HEAD');
const isPush = env.RELEASE_EVENT === 'push';
const cfRoot = 'https://api.cloudflare.com/client/v4/accounts/' + env.CLOUDFLARE_ACCOUNT_ID + '/workers';
const scriptRoot = '/scripts/' + worker;
function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])]));
  return x;
}
function same(a, b, label) {
  // Never include configuration values in assertion output or logs.
  if (JSON.stringify(canonical(a)) !== JSON.stringify(canonical(b))) throw Error(label + ' changed; refusing release');
}
async function request(url, token, method = 'GET', body) {
  assert(token, 'Required API token is absent');
  const response = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(method + ' request failed: HTTP ' + response.status);
  return response.json();
}
async function cf(endpoint, method = 'GET', body) {
  const data = await request(cfRoot + endpoint, env.CLOUDFLARE_API_TOKEN, method, body);
  assert(data.success && data.result, 'Cloudflare API returned no successful result');
  return data.result;
}
async function gh(endpoint) {
  return request('https://api.github.com/repos/' + env.GITHUB_REPOSITORY + endpoint, env.GH_TOKEN);
}
function verifyScope() {
  git('merge-base', '--is-ancestor', productionSource, currentSha());
  const changed = git('diff', '--name-only', productionSource, currentSha()).split('\n').filter(Boolean);
  assert(changed.length && changed.every(file => allowed.has(file)), 'Source diff includes an unapproved file');
  assert(changed.includes('src/app/lms/page.tsx') && changed.includes('src/app/(public)/mail/page.tsx'), 'Required public changes missing');
  console.log('Approved file-only source diff verified: ' + changed.length + ' paths');
}
async function version(id) {
  assert(uuid.test(id), 'Invalid version ID');
  return cf(scriptRoot + '/versions/' + id);
}
async function active() {
  const result = await cf(scriptRoot + '/deployments');
  const versions = result.deployments?.[0]?.versions;
  assert(versions?.length === 1 && versions[0].percentage === 100 && uuid.test(versions[0].version_id), 'Production traffic is not a single verified version');
  return versions[0].version_id;
}
async function latest() {
  const result = await cf(scriptRoot + '/versions?per_page=1');
  assert(uuid.test(result.items?.[0]?.id || ''), 'Cannot identify most recent version');
  return result.items[0].id;
}
async function settings() {
  const domains = await cf('/domains');
  assert(Array.isArray(domains), 'Cannot inspect existing domain mapping');
  assert(domains.some(d => d.hostname === 'mkety.com' && d.service === worker), 'Unexpected apex mapping');
  assert(domains.some(d => d.hostname === 'app.mkety.com' && d.service === 'mkety-app-host'), 'Unexpected app-host mapping');
  return {
    script: await cf(scriptRoot + '/script-settings'),
    domains: domains.filter(d => d.service === worker || d.hostname === 'app.mkety.com').sort((a, b) => a.hostname.localeCompare(b.hostname)),
    subdomain: await cf(scriptRoot + '/subdomain'),
    schedules: await cf(scriptRoot + '/schedules'),
  };
}
function resources(v) {
  const r = v.resources;
  assert(r?.script?.etag && Array.isArray(r.bindings) && r.script_runtime, 'Incomplete Worker version metadata');
  return {
    bindings: r.bindings.slice().sort((a, b) => a.name.localeCompare(b.name)),
    runtime: r.script_runtime,
    handlers: r.script.handlers || [],
    namedHandlers: r.script.named_handlers || [],
  };
}
async function preflight() {
  verifyScope();
  const run = await gh('/actions/runs/' + productionRun);
  assert(run.head_sha === productionSource && run.conclusion === 'success', 'Last known production source evidence is invalid');
  const id = await active();
  const original = await version(productionCodeVersion);
  const live = await version(id);
  assert(live.resources?.script?.etag && live.resources.script.etag === original.resources?.script?.etag, 'Active code no longer matches the verified production baseline');
  assert(await latest() === id, 'Latest uploaded version differs from active production; do not inherit settings');
  const baseline = { id, resources: resources(live), settings: await settings(), sha: currentSha() };
  const hyperdrive = baseline.resources.bindings.filter(b => b.name === 'MKETY_DB' && b.type === 'hyperdrive');
  assert(hyperdrive.length === 1 && hyperdrive[0].id, 'Production Hyperdrive is missing or ambiguous');
  fs.writeFileSync(snapshotFile, JSON.stringify(baseline), { mode: 0o600 });
  console.log('Read-only production baseline verified. Active version: ' + id + '; existing binding count: ' + baseline.resources.bindings.length);
}
function baseline() {
  const b = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  assert(b.sha === currentSha(), 'Baseline snapshot belongs to another source');
  return b;
}
async function verifyMain() {
  assert(isPush && env.GITHUB_REF === 'refs/heads/main' && currentSha() === env.GITHUB_SHA, 'Promotion allowed only on exact authorized main push');
  const main = await gh('/branches/main');
  assert(main.commit.sha === currentSha(), 'Main advanced; refusing stale release');
}
async function gates() {
  await verifyMain();
  const parents = git('show', '-s', '--format=%P', 'HEAD').split(' ');
  assert(parents.length === 2, 'Use a merge commit so the certified candidate head can be proven');
  const candidate = '349af70607450d308bcf2b521e7688618c9f6157';
  git('merge-base', '--is-ancestor', candidate, currentSha());
  const retryDelta = git('diff', '--name-only', 'f17a5d10b2805a89eda16d4065a5da37aaccdd0b', currentSha()).split('\n').filter(Boolean);
  assert(retryDelta.every(f => f === 'scripts/release-public-copy.mjs' || f === '.github/workflows/mkety-public-copy-scoped-release.yml'), 'Retry is not tooling-only');
  const delta = git('diff', '--name-only', candidate, currentSha()).split('\n').filter(Boolean);
  assert(delta.every(f => f === 'customer-apps/assist/src/index.ts' || f === '.github/workflows/mkety-mail-isolated-test-routing.yml' || f === 'scripts/release-public-copy.mjs' || f === '.github/workflows/mkety-public-copy-scoped-release.yml'), 'Merge differs from certified candidate');
  const candidateRuns = await gh('/actions/workflows/mkety-public-candidate-deploy.yml/runs?head_sha=' + candidate + '&event=pull_request&status=success&per_page=20');
  assert(candidateRuns.workflow_runs.some(r => r.head_sha === candidate && r.conclusion === 'success'), 'Exact candidate did not pass isolated runtime validation');
  // Original exact application candidate passed vinext; retry changes only release tooling.
  const packaging = await gh('/actions/workflows/mkety-cloudflare-vinext-smoke.yml/runs?head_sha=' + candidate + '&status=success&per_page=20');
  assert(packaging.workflow_runs.some(r => r.head_sha === candidate && r.conclusion === 'success'), 'Original application packaging proof missing');
  for (const file of ['ci.yml']) {
    let passed = false;
    for (let i = 0; i < 60; i++) {
      const runs = await gh('/actions/workflows/' + file + '/runs?head_sha=' + currentSha() + '&event=push&per_page=20');
      if (runs.workflow_runs.some(r => r.head_sha === currentSha() && r.conclusion === 'success')) { passed = true; break; }
      if (runs.workflow_runs.some(r => r.head_sha === currentSha() && r.status === 'completed' && r.conclusion === 'failure')) throw Error(file + ' failed');
      await pause(15000);
    }
    assert(passed, file + ' did not pass exact main SHA');
  }
  await verifyMain();
}
function configure() {
  assert(isPush || env.RELEASE_EVENT === 'pull_request', 'Build configuration requires release workflow');
  const b = baseline();
  const config = JSON.parse(fs.readFileSync('wrangler.jsonc', 'utf8'));
  assert(config.name === worker, 'Unexpected target');
  const h = b.resources.bindings.find(x => x.name === 'MKETY_DB' && x.type === 'hyperdrive');
  config.hyperdrive = [{ binding: 'MKETY_DB', id: h.id }];
  config.keep_vars = true;
  delete config.vars;
  delete config.route;
  delete config.routes;
  delete config.triggers;
  // Version upload does not attach routes or update triggers.
  config.compatibility_date = b.resources.runtime.compatibility_date;
  config.compatibility_flags = b.resources.runtime.compatibility_flags;
  assert(config.compatibility_date && Array.isArray(config.compatibility_flags), 'Cannot preserve compatibility settings');
  fs.writeFileSync('wrangler.jsonc', JSON.stringify(config, null, 2) + '\n');
}
async function unchanged(b) {
  same(await settings(), b.settings, 'Worker settings/domain mappings/triggers');
  same(resources(await version(b.id)), b.resources, 'Original version configuration');
}
// Extract text with a real HTML parser, not a string sanitizer. The result is
// used only for acceptance assertions and is never rendered or evaluated.
function visibleText(html) {
  return execFileSync('python3', ['-c', [
    'import sys',
    'from html.parser import HTMLParser',
    'class VisibleText(HTMLParser):',
    '    def __init__(self):',
    '        super().__init__(convert_charrefs=True)',
    '        self.hidden = 0',
    '        self.parts = []',
    '    def handle_starttag(self, tag, attrs):',
    "        if tag in ('script', 'style', 'template'): self.hidden += 1",
    "        if not self.hidden and tag == 'a':",
    "            self.parts.extend(value for key, value in attrs if key == 'href' and value)",
    '    def handle_endtag(self, tag):',
    "        if tag in ('script', 'style', 'template') and self.hidden: self.hidden -= 1",
    '    def handle_data(self, data):',
    '        if not self.hidden: self.parts.append(data)',
    'parser = VisibleText()',
    'parser.feed(sys.stdin.read())',
    "print(' '.join(parser.parts))",
  ].join('\n')], { input: html, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}
async function smoke(expectNew) {
  for (const [url, required] of [
    ['https://mkety.com/api/health', []],
    ['https://mkety.com/', expectNew ? ['Explore Mkety Assist', 'Explore Mkety LMS'] : []],
    ['https://mkety.com/lms', expectNew ? ['Your own learning platform. Your own brand.', 'Can I see Mkety LMS in action?', 'academy.mkety.com'] : null],
    ['https://mkety.com/mail', expectNew ? ['Secure business communication, built into Mkety Mail.', 'Mail Starter', 'Mail Growth', 'Mail Business'] : []],
    ['https://mkety.com/pricing', ['Starter']],
    ['https://mkety.com/academy', ['Ready to learn?']],
    ['https://mkety.com/platform', []],
    ['https://mkety.com/docs', []],
    ['https://mkety.com/llms.txt', expectNew ? ['https://mkety.com/lms', 'https://assist.mkety.com'] : []],
  ]) {
    if (required === null) continue;
    let ok = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const response = await fetch(url, { redirect: 'follow', cache: 'no-store', headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30000) });
        const html = await response.text();
        const visible = visibleText(html);
        ok = response.ok && required.every(s => visible.includes(s));
        if (expectNew && url.endsWith('/mail')) ok = ok && !/coming\s+soon|production-certified|gateway certification|gateway acceptance|will ship/i.test(visible);
      } catch { ok = false; }
      if (ok) break;
      await pause(2000);
    }
    assert(ok, 'Public smoke failed: ' + url);
  }
}
async function deploy(id) {
  assert(isPush && uuid.test(id), 'Invalid deployment target');
  await cf(scriptRoot + '/deployments', 'POST', { strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }] });
  for (let i = 0; i < 10; i++) {
    if (await active() === id) return;
    await pause(2000);
  }
  throw Error('Version activation was not confirmed');
}
function prepareArtifact() {
  const b = baseline();
  const configs = fs.readdirSync('dist', { withFileTypes: true }).filter(e => e.isDirectory() && e.name !== 'client').map(e => path.join('dist', e.name, 'wrangler.json')).filter(p => fs.existsSync(p)).filter(p => JSON.parse(fs.readFileSync(p, 'utf8')).name === worker);
  assert(configs.length === 1, 'Cannot identify unique central Worker artifact');
  const config = JSON.parse(fs.readFileSync(configs[0], 'utf8'));
  // Vinext materializes absent options as empty objects/arrays and may omit
  // keep_vars. Reject any effective override, not harmless serialized defaults.
  for (const key of ['routes', 'route', 'triggers', 'vars']) {
    const value = config[key];
    const empty = value == null || value === '' || (typeof value === 'object' && Object.keys(value).length === 0) ||
      (key === 'triggers' && typeof value === 'object' && Object.keys(value).every(k => k === 'crons') && Array.isArray(value.crons) && value.crons.length === 0);
    assert(empty, 'Generated artifact contains nonempty ' + key);
    delete config[key];
  }
  assert(config.keep_vars !== false, 'Generated artifact explicitly disables variable preservation');
  config.keep_vars = true;
  assert(config.compatibility_date === b.resources.runtime.compatibility_date, 'Generated compatibility date differs');
  same(config.compatibility_flags, b.resources.runtime.compatibility_flags, 'Generated compatibility flags');
  assert(config.hyperdrive?.length === 1 && config.hyperdrive[0].id === b.resources.bindings.find(x => x.name === 'MKETY_DB').id, 'Generated artifact lost database binding');
  fs.writeFileSync(configs[0], JSON.stringify(config, null, 2) + '\n');
  console.log('Generated artifact verified: empty defaults normalized, keep_vars enforced, exact Hyperdrive and compatibility settings retained');
  return configs[0];
}
function checkArtifact() {
  const config = prepareArtifact();
  execFileSync('pnpm', ['exec', 'wrangler', 'versions', 'upload', '--config', config, '--keep-vars', '--strict', '--dry-run'], { stdio: ['ignore', 'pipe', 'pipe'] });
  console.log('Inactive-version packaging dry-run passed; no version uploaded');
}
async function promote() {
  await verifyMain();
  const b = baseline();
  assert(await active() === b.id && await latest() === b.id, 'Production changed since preflight');
  await unchanged(b);
  await smoke(false);
  const configPath = prepareArtifact();
  const output = path.join(env.RUNNER_TEMP, 'mkety-public-copy-version.jsonl');
  fs.writeFileSync(output, '', { mode: 0o600 });
  // Upload only an inactive version. No secrets-file, trigger deployment or route update.
  // Do not echo Wrangler output: it can include plain binding values.
  try {
    execFileSync('pnpm', ['exec', 'wrangler', 'versions', 'upload', '--config', configPath, '--keep-vars', '--strict', '--tag', currentSha(), '--message', 'Approved public product copy'], { env: { ...env, WRANGLER_OUTPUT_FILE_PATH: output }, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch { throw Error('Inactive Worker version upload failed; no traffic promotion attempted'); }
  const records = fs.readFileSync(output, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const uploaded = records.filter(row => row.type === 'version-upload' && row.worker_name === worker);
  assert(uploaded.length === 1 && uuid.test(uploaded[0].version_id), 'Missing exact version upload evidence');
  const next = uploaded[0].version_id;
  assert(next !== b.id && await latest() === next && await active() === b.id, 'Unexpected concurrent deployment/version');
  same(resources(await version(next)), b.resources, 'Inactive version bindings/runtime');
  await unchanged(b);
  await verifyMain();
  assert(await active() === b.id && await latest() === next, 'Production advanced before activation');
  try {
    await deploy(next);
    await smoke(true);
    await unchanged(b);
    assert(await active() === next, 'New version is not active');
    console.log('Scoped release verified: ' + next + '; previous version: ' + b.id);
  } catch {
    if (await active() === next) {
      await deploy(b.id);
      await smoke(false);
      console.log('Rolled back to original production version ' + b.id);
    }
    throw Error('Scoped production acceptance failed; inspect deployment state');
  }
}
const operations = { preflight, gates, configure, checkArtifact, promote };
const operation = operations[process.argv[2]];
assert(operation, 'Unknown release operation');
await operation();
