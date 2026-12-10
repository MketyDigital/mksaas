const mockRequireProjectAccess = jest.fn();
const mockRequireEntitlement = jest.fn();
const mockAgentFindFirst = jest.fn();
const mockAgentValues = jest.fn();

jest.mock('@/features/projects/server/access', () => ({
  requireProjectAccess: (...args: unknown[]) => mockRequireProjectAccess(...args),
}));

jest.mock('@/features/entitlements/server/authorization', () => ({
  requireEntitlement: (...args: unknown[]) => mockRequireEntitlement(...args),
}));

jest.mock('@/shared/db/request', () => ({
  withRequestDatabase: (work: (database: unknown) => Promise<unknown>) =>
    work({
      query: { agents: { findFirst: mockAgentFindFirst } },
      insert: () => ({ values: mockAgentValues }),
    }),
}));

jest.mock('next/navigation', () => ({ redirect: jest.fn() }));

import { createAiStudioAgentDraft } from './actions';

describe('AI Studio agent draft action', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRequireProjectAccess.mockResolvedValue({
      status: 'ok',
      canManage: true,
      session: { user: { id: 'user-1' } },
      tenant: { id: 'tenant-1', slug: 'mkety' },
      project: { id: 'project-1', slug: 'support-portal' },
    });
    mockRequireEntitlement.mockResolvedValue(undefined);
    mockAgentFindFirst.mockResolvedValue(null);
    mockAgentValues.mockResolvedValue(undefined);
  });

  it('creates a project-scoped draft only after workspace entitlement and manager checks', async () => {
    const formData = new FormData();
    formData.set('tenantSlug', 'mkety');
    formData.set('projectSlug', 'support-portal');
    formData.set('name', 'Support Assistant');
    formData.set('instructions', 'Answer support questions with concise steps.');

    await createAiStudioAgentDraft(formData);

    expect(mockRequireEntitlement).toHaveBeenCalledWith({ tenantId: 'tenant-1', entitlement: 'workspace.ai' });
    expect(mockAgentValues).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        projectId: 'project-1',
        name: 'Support Assistant',
        slug: 'support-assistant',
        status: 'draft',
      }),
    );
  });

  it('rejects non-managers before writing', async () => {
    mockRequireProjectAccess.mockResolvedValue({ status: 'ok', canManage: false });
    const formData = new FormData();
    formData.set('tenantSlug', 'mkety');
    formData.set('projectSlug', 'support-portal');
    formData.set('name', 'Support Assistant');

    await expect(createAiStudioAgentDraft(formData)).rejects.toThrow(/manager/i);
    expect(mockAgentValues).not.toHaveBeenCalled();
  });
});
