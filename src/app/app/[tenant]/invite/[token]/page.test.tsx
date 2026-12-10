jest.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); } }));
jest.mock('@/shared/db/request', () => ({ withRequestDatabase: (work: () => Promise<unknown>) => work() }));
jest.mock('@/shared/lib/tenant', () => ({ getTenantBySlug: jest.fn() }));
jest.mock('@/shared/lib/auth', () => ({ auth: jest.fn() }));
jest.mock('@/features/admin/services/invite-service', () => ({ validateInviteToken: jest.fn(), acceptInvite: jest.fn() }));

import { acceptInvite, validateInviteToken } from '@/features/admin/services/invite-service';
import { auth } from '@/shared/lib/auth';
import { getTenantBySlug } from '@/shared/lib/tenant';
import InvitePage from './page';

describe('workspace invitation entry', () => {
  const params = Promise.resolve({ tenant: 'acme', token: 'invite-token' });
  beforeEach(() => {
    jest.clearAllMocks();
    (getTenantBySlug as jest.Mock).mockResolvedValue({ id: 'tenant-1' });
    (validateInviteToken as jest.Mock).mockResolvedValue({ success: true, data: { email: 'owner@example.com' } });
  });

  it('returns to the invitation after sign-in', async () => {
    (auth as jest.Mock).mockResolvedValue(null);
    await expect(InvitePage({ params })).rejects.toThrow('REDIRECT:/login?returnTo=%2Fapp%2Facme%2Finvite%2Finvite-token');
  });

  it('takes an accepted owner to the workspace', async () => {
    (auth as jest.Mock).mockResolvedValue({ user: { id: 'user-1', email: 'owner@example.com' } });
    (acceptInvite as jest.Mock).mockResolvedValue({ success: true });
    await expect(InvitePage({ params })).rejects.toThrow('REDIRECT:/app/acme');
  });
});
