import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const id = /^[a-f0-9]{32}$/;
const fail = () => new Error('Hyperdrive fresh-read configuration not verified.');

export function verifyFreshHyperdrive(response, expected) {
  const config = response?.result;
  if (response?.success !== true || config?.id !== expected.configId ||
      config?.caching?.disabled !== true ||
      config?.origin?.host !== expected.originHost ||
      config?.origin?.database !== expected.originDatabase ||
      Number(config?.origin?.port ?? 5432) !== expected.originPort ||
      config?.origin?.scheme !== 'postgres') throw fail();
  return { verified: true, cachingDisabled: true, originMatched: true };
}

/** Ops only; a single authenticated GET. Never log provider response or credentials. */
export async function inspectFreshHyperdrive(settings, fetcher = fetch) {
  const { accountId, configId, token, originHost, originDatabase, originPort = 5432 } = settings;
  if (!id.test(accountId ?? '') || !id.test(configId ?? '') || !token ||
      typeof originHost !== 'string' || !originHost || typeof originDatabase !== 'string' || !originDatabase ||
      !Number.isInteger(originPort) || originPort < 1 || originPort > 65535) throw fail();
  try {
    const response = await fetcher('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/hyperdrive/configs/' + configId, {
      method: 'GET', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) { await response.body?.cancel().catch(() => {}); throw fail(); }
    return verifyFreshHyperdrive(await response.json(), { configId, originHost, originDatabase, originPort });
  } catch { throw fail(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await inspectFreshHyperdrive({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      configId: process.env.MKETY_HYPERDRIVE_ID,
      token: process.env.CLOUDFLARE_API_TOKEN,
      originHost: process.env.MKETY_PRIMARY_DB_HOST,
      originDatabase: process.env.MKETY_PRIMARY_DB_NAME,
      originPort: Number(process.env.MKETY_PRIMARY_DB_PORT ?? 5432),
    });
    console.log(JSON.stringify(result));
  } catch {
    console.error('Hyperdrive fresh-read configuration not verified.');
    process.exitCode = 1;
  }
}
