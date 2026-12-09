/** @jest-environment node */
import { getRequestDatabaseContext, runWithRequestDatabaseContext } from '@/shared/db/request-context';

const catalog = jest.fn();
jest.mock('@/features/billing/server/active-catalog', () => ({ getActiveSelfServicePlans: (...args: unknown[]) => catalog(...args) }));
let requestNumber = 0;
jest.mock('@/shared/db/request', () => ({
  withRequestDatabase: (work: (database: object) => Promise<unknown>) => {
    const database = { requestNumber: ++requestNumber };
    return runWithRequestDatabaseContext(database, () => work(database));
  },
}));

let mockExternalClients = false;
jest.mock('@/features/mail/server/external-clients', () => ({ mailExternalClientsEnabled: () => mockExternalClients }));

import MketyMailPublicPage from './page';

describe('public Mail catalog request lifecycle', () => {
  it('shows only available public features without release-roadmap wording', async () => {
    catalog.mockResolvedValue([]);
    mockExternalClients = false;
    const disabled = JSON.stringify(await MketyMailPublicPage());
    expect(disabled).not.toMatch(/coming soon|production-certified|gateway certification|will ship/i);
    expect(disabled).not.toContain('Mail apps & device setup');
    mockExternalClients = true;
    const enabled = JSON.stringify(await MketyMailPublicPage());
    expect(enabled).toContain('Mail apps & device setup');
    expect(enabled).not.toMatch(/coming soon|production-certified|gateway certification|will ship/i);
    mockExternalClients = false;
  });

  it('reads active Mail plans with a fresh database context for each page request', async () => {
    const databases: unknown[] = [];
    catalog.mockImplementation(async (_keys: unknown, explicitDatabase: unknown) => {
      const database = getRequestDatabaseContext();
      if (!database) throw new Error('Mail pricing read escaped its database request scope.');
      expect(explicitDatabase).toBe(database);
      databases.push(database);
      return [];
    });
    await MketyMailPublicPage();
    await MketyMailPublicPage();
    expect(databases).toHaveLength(2);
    expect(databases[0]).not.toBe(databases[1]);
  });
});
