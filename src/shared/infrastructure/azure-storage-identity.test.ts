/** @jest-environment node */
import { createAzureStorageTokenSource } from './azure-storage-identity';

const prefix = 'MKETY_TEST_STORAGE';
const keys = ['AUTH_MODE', 'CLIENT_ID', 'TENANT_ID', 'CLIENT_SECRET'].map(key => prefix + '_' + key);
const client = '12345678-1234-1234-1234-123456789abc';
const tenant = '87654321-4321-4321-4321-cba987654321';
const signal = new AbortController().signal;

describe('portable storage identity', () => {
  let previous: (string | undefined)[];
  beforeEach(() => {
    previous = keys.map(key => process.env[key]);
    keys.forEach(key => delete process.env[key]);
  });
  afterEach(() => keys.forEach((key, i) => {
    if (previous[i] === undefined) delete process.env[key];
    else process.env[key] = previous[i];
  }));
  function configure() {
    process.env[keys[0]] = 'client-credentials';
    process.env[keys[1]] = client;
    process.env[keys[2]] = tenant;
    process.env[keys[3]] = 'fixture-secret';
  }
  it('uses the explicit tenant and storage scope, caches only within the source, and never retries', async () => {
    configure();
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600 }));
    const source = createAzureStorageTokenSource(prefix, fetcher);
    await expect(source(signal)).resolves.toBe('fixture-token');
    await expect(source(signal)).resolves.toBe('fixture-token');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token',
      expect.objectContaining({ method: 'POST', redirect: 'error', body: expect.any(URLSearchParams) }));
    const body = fetcher.mock.calls[0][1]?.body as URLSearchParams;
    expect(body.get('scope')).toBe('https://storage.azure.com/.default');
    expect(body.get('client_id')).toBe(client);
    expect(body.get('client_secret')).toBe('fixture-secret');
    fetcher.mockResolvedValueOnce(new Response('sensitive error', { status: 401 }));
    await expect(createAzureStorageTokenSource(prefix, fetcher)(signal)).rejects.toThrow('Azure storage identity unavailable.');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects mixed, incomplete and unknown credential modes without network access', () => {
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
    configure();
    delete process.env[keys[3]];
    expect(() => createAzureStorageTokenSource(prefix, fetcher)).toThrow('identity unavailable');
    process.env[keys[0]] = 'managed-identity';
    expect(() => createAzureStorageTokenSource(prefix, fetcher)).toThrow('identity unavailable');
    process.env[keys[0]] = 'automatic';
    expect(() => createAzureStorageTokenSource(prefix, fetcher)).toThrow('identity unavailable');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('rejects malformed tokens and aborts without dispatch', async () => {
    configure();
    const fetcher = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
    fetcher.mockResolvedValueOnce(Response.json({ access_token: 'bad\nheader', token_type: 'Bearer', expires_in: 3600 }));
    const source = createAzureStorageTokenSource(prefix, fetcher);
    await expect(source(signal)).rejects.toThrow('identity unavailable');
    const aborted = new AbortController();
    aborted.abort();
    await expect(source(aborted.signal)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
