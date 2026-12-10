jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('drizzle-orm', () => ({
  and: jest.fn((...values) => values),
  desc: jest.fn((value) => value),
  eq: jest.fn((...values) => values),
  gt: jest.fn((...values) => values),
  inArray: jest.fn((...values) => values),
  isNotNull: jest.fn((value) => value),
  isNull: jest.fn((value) => value),
  lte: jest.fn((...values) => values),
  or: jest.fn((...values) => values),
  sql: jest.fn(),
}));
jest.mock('@/features/billing/server/catalog-seed', () => ({ seedSelfServiceBillingCatalog: jest.fn() }));
jest.mock('@/features/enterprise-checkout/server/service', () => ({ enterpriseCheckoutService: { createEnterpriseCheckout: jest.fn() } }));
jest.mock('@/features/admin/services/invitation-mail', () => ({ deliverTenantInvitation: jest.fn() }));
jest.mock('@/features/enterprise-checkout/domain', () => ({
  formatUsdMinorUnits: jest.fn(),
  parseUsdAmountToMinorUnits: jest.fn(),
}));
jest.mock('@/features/entitlements/server/resolver', () => ({ hasEntitlement: jest.fn() }));
jest.mock('@/features/mail/server/first-party-smtp-credential', () => ({
  createFirstPartySmtpCredentialRecord: jest.fn(),
}));
jest.mock('@/features/mail/server/platform-sender', () => ({ sendPlatformMail: jest.fn() }));
jest.mock('@/features/platform-content/server/authorization', () => ({
  requirePlatformControlAccess: jest.fn(),
}));
jest.mock('@/shared/db/server-action', () => ({ withServerActionDatabase: jest.fn() }));
jest.mock('@/shared/db', () => ({ db: { transaction: jest.fn() } }));
jest.mock('@/shared/db/platform-control-mutation', () => ({
  runPlatformControlMutation: jest.fn(({ work }) => work()),
}));
jest.mock('@/shared/db/schema', () => ({
  tenants: { id: 'tenants.id', slug: 'tenants.slug', name: 'tenants.name' },
  roles: { id: 'roles.id' },
  tenantInvitations: { id: 'invitations.id' },
  mailEnterpriseOffers: { id: 'offers.id', tenantId: 'offers.tenantId', status: 'offers.status', endsAt: 'offers.endsAt', orderId: 'offers.orderId' },
  tenantEntitlementOverrides: {
    id: 'overrides.id',
    tenantId: 'overrides.tenantId',
    entitlementKey: 'overrides.entitlementKey',
    effect: 'overrides.effect',
    expiresAt: 'overrides.expiresAt',
  },
  mailWorkspaces: { id: 'workspaces.id', tenantId: 'workspaces.tenantId', status: 'workspaces.status' },
  mailMailboxes: { id: 'mailboxes.id', tenantId: 'mailboxes.tenantId', workspaceId: 'mailboxes.workspaceId', domainId: 'mailboxes.domainId', localPart: 'mailboxes.localPart', status: 'mailboxes.status' },
  mailDomains: { id: 'domains.id', domain: 'domains.domain', status: 'domains.status', sendingEnabled: 'domains.sendingEnabled', spfStatus: 'domains.spfStatus', dkimStatus: 'domains.dkimStatus', dmarcStatus: 'domains.dmarcStatus' },
  mailAppPasswords: { id: 'mailAppPasswords.id' },
  auditEvents: { id: 'audit.id', action: 'audit.action', entityType: 'audit.entityType', entityId: 'audit.entityId' },
}));
jest.mock('@/shared/lib/permissions', () => ({ requirePermission: jest.fn() }));
jest.mock('@/shared/services/audit-service', () => ({ logAuditEvent: jest.fn() }));
jest.mock('./runtime-config', () => ({ getFirstPartyMailTenantId: jest.fn(() => 'reserved-tenant') }));
jest.mock('./commercial', () => ({ MAIL_INTERNAL_CUSTOM_PROFILE_KEY: 'mail-internal-custom' }));
jest.mock('../commercial/plans', () => ({ isMailPlanKey: jest.fn() }));
jest.mock('../commercial/enterprise-offers', () => ({ parseMailEnterpriseOfferInput: jest.fn() }));

import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { hasEntitlement } from '@/features/entitlements/server/resolver';
import { db } from '@/shared/db';
import { withServerActionDatabase } from '@/shared/db/server-action';
import { auditEvents, mailEnterpriseOffers, mailWorkspaces, roles, tenantEntitlementOverrides, tenantInvitations, tenants } from '@/shared/db/schema';
import { requirePermission } from '@/shared/lib/permissions';
import { logAuditEvent } from '@/shared/services/audit-service';
import { createFirstPartySmtpCredentialRecord } from '@/features/mail/server/first-party-smtp-credential';
import { getFirstPartyMailTenantId } from './runtime-config';

import { bootstrapFirstPartyMailWorkspace, createFirstPartySmtpCredential, createMailEnterpriseOfferPaymentLink } from './admin-actions';
import { enterpriseCheckoutService } from '@/features/enterprise-checkout/server/service';
import { formatUsdMinorUnits, parseUsdAmountToMinorUnits } from '@/features/enterprise-checkout/domain';
import { parseMailEnterpriseOfferInput } from '../commercial/enterprise-offers';
import { deliverTenantInvitation } from '@/features/admin/services/invitation-mail';
import { sendPlatformMail } from '@/features/mail/server/platform-sender';

const mockRequireAccess = requirePlatformControlAccess as jest.MockedFunction<typeof requirePlatformControlAccess>;
const mockRequirePermission = requirePermission as jest.MockedFunction<typeof requirePermission>;
const mockAudit = logAuditEvent as jest.MockedFunction<typeof logAuditEvent>;
const mockTransaction = db.transaction as jest.Mock;
const mockWithServerActionDatabase = withServerActionDatabase as jest.MockedFunction<typeof withServerActionDatabase>;
const mockHasEntitlement = hasEntitlement as jest.MockedFunction<typeof hasEntitlement>;
const mockCreateCredential = createFirstPartySmtpCredentialRecord as jest.MockedFunction<typeof createFirstPartySmtpCredentialRecord>;
const mockGetFirstPartyTenantId = getFirstPartyMailTenantId as jest.MockedFunction<typeof getFirstPartyMailTenantId>;

describe('new Mail Enterprise customer', () => {
  it('creates a workspace and owner invite, then sends the contract to a separate payer', async () => {
    jest.clearAllMocks();
    mockWithServerActionDatabase.mockImplementation(async (work) => work());
    mockRequireAccess.mockResolvedValue({ userId: 'operator-1' } as never);
    mockRequirePermission.mockResolvedValue(undefined as never);
    (parseUsdAmountToMinorUnits as jest.Mock).mockReturnValue(10000n);
    (formatUsdMinorUnits as jest.Mock).mockReturnValue('100.00');
    (parseMailEnterpriseOfferInput as jest.Mock).mockImplementation((input) => input);
    (deliverTenantInvitation as jest.Mock).mockResolvedValue('queued');
    (sendPlatformMail as jest.Mock).mockResolvedValue({ ok: true });
    let selectCount = 0;
    const selectRows = [[{ id: 'tenant-1' }], [], []];
    const tx = {
      select: jest.fn(() => {
        const chain = { from: jest.fn(), where: jest.fn(), for: jest.fn(), limit: jest.fn() };
        chain.from.mockReturnValue(chain); chain.where.mockReturnValue(chain); chain.for.mockReturnValue(chain);
        chain.limit.mockResolvedValue(selectRows[selectCount++]);
        return chain;
      }),
      insert: jest.fn((table) => ({ values: jest.fn(() => ({ returning: jest.fn(async () => {
        if (table === tenants) return [{ id: 'tenant-1', slug: 'new-tenant', name: 'New customer' }];
        if (table === roles) return [{ id: 'role-1' }];
        if (table === tenantInvitations) return [{ id: 'invite-1' }];
        if (table === mailEnterpriseOffers) return [{ id: 'offer-1' }];
        return [];
      }) })) })),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn(() => ({ returning: jest.fn().mockResolvedValue([{ id: 'offer-1' }]) })) })) })),
    };
    mockTransaction.mockImplementation(async (work) => work(tx));
    (enterpriseCheckoutService.createEnterpriseCheckout as jest.Mock).mockImplementation(async (_input, context) => {
      await context.onOrderCreated('order-1');
      return { orderId: 'order-1', provider: 'kora', redirectUrl: 'https://mkety.com/pay', status: 'checkout_created' };
    });
    const form = new FormData();
    for (const [key, value] of Object.entries({ targetTenantId: 'new', newWorkspaceName: 'New customer', workspaceOwnerEmail: 'owner@example.com', offerName: 'Mail agreement', amountUsd: '100', termDays: '365', provider: 'kora', customerName: 'Billing contact', customerEmail: 'payer@example.com', domains: '1', mailboxes: '2', teamSeats: '1', sharedInboxes: '1', storageGb: '10', outboundMessagesPerMonth: '100', customerUpdateDeliveriesPerMonth: '100', maxRecipientsPerCustomerUpdate: '10' })) form.set(key, value);
    const result = await createMailEnterpriseOfferPaymentLink('mkety-ops', form);
    expect(result.ok).toBe(true);
    expect(deliverTenantInvitation).toHaveBeenCalledWith('New customer', expect.objectContaining({ email: 'owner@example.com' }), expect.any(Function));
    expect(sendPlatformMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'payer@example.com', text: expect.stringContaining('365 days') }));
    expect(tx.insert).toHaveBeenCalledWith(auditEvents);
  });
});

describe('first-party SMTP credential server action', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWithServerActionDatabase.mockImplementation(async (work) => work());
    mockRequireAccess.mockResolvedValue({ userId: 'operator-1', email: 'operator@mkety.com' } as never);
    mockRequirePermission.mockResolvedValue(undefined as never);
    mockHasEntitlement.mockResolvedValue(true as never);
    mockGetFirstPartyTenantId.mockReturnValue('reserved-tenant');
    mockCreateCredential.mockResolvedValue({ id: 'smtp-credential-1', secret: 'mkmail-test-only' });
    mockAudit.mockResolvedValue(undefined as never);

    const selectQuery = {
      from: jest.fn(),
      innerJoin: jest.fn(),
      where: jest.fn(),
      limit: jest.fn().mockResolvedValue([{
        mailbox: { id: 'mailbox-1', tenantId: 'reserved-tenant', status: 'active' },
        domain: {
          status: 'sending_ready',
          sendingEnabled: true,
          spfStatus: 'verified',
          dkimStatus: 'verified',
          dmarcStatus: 'verified',
        },
      }]),
    };
    selectQuery.from.mockReturnValue(selectQuery);
    selectQuery.innerJoin.mockReturnValue(selectQuery);
    selectQuery.where.mockReturnValue(selectQuery);

    const queryDb = db as unknown as {
      query: {
        tenants: { findFirst: jest.Mock };
        mailWorkspaces: { findFirst: jest.Mock };
      };
      select: jest.Mock;
    };
    queryDb.query = {
      tenants: { findFirst: jest.fn().mockResolvedValue({ id: 'reserved-tenant', slug: 'mkety-ops' }) },
      mailWorkspaces: { findFirst: jest.fn().mockResolvedValue({ id: 'workspace-1', status: 'active' }) },
    };
    queryDb.select = jest.fn(() => selectQuery);
  });

  it('runs credential creation inside a fresh server-action database context', async () => {
    await expect(createFirstPartySmtpCredential('mkety', {}, new FormData())).resolves.toEqual({ secret: 'mkmail-test-only' });

    expect(mockWithServerActionDatabase).toHaveBeenCalledTimes(1);
  });
});

describe('first-party Mail workspace bootstrap', () => {
  let grantExists: boolean;
  let denyExists: boolean;
  let workspace: Record<string, unknown> | null;
  let insertedGrants: Array<Record<string, unknown>>;
  let insertedWorkspaces: Array<Record<string, unknown>>;
  let workspaceUpdates: Array<Record<string, unknown>>;
  let overrideReads: number;
  let auditExists: boolean;
  let insertedAudits: Array<Record<string, unknown>>;
  let tx: Record<string, unknown>;

  beforeEach(() => {
    jest.clearAllMocks();
    grantExists = false;
    denyExists = false;
    workspace = null;
    insertedGrants = [];
    insertedWorkspaces = [];
    workspaceUpdates = [];
    overrideReads = 0;
    auditExists = false;
    insertedAudits = [];
    mockRequireAccess.mockResolvedValue({ userId: 'operator-1', email: 'operator@mkety.com' } as never);
    mockRequirePermission.mockResolvedValue(undefined as never);

    const selectQuery = () => {
      let table: unknown;
      const query: Record<string, unknown> = {
        from: (selectedTable: unknown) => {
          table = selectedTable;
          return query;
        },
        where: () => query,
        for: () => query,
        limit: async () => {
          if (table === tenants) return [{ id: 'reserved-tenant', slug: 'mkety-ops' }];
          if (table === tenantEntitlementOverrides) {
            overrideReads += 1;
            if (denyExists && overrideReads === 1) return [{ id: 'deny-1' }];
            if (grantExists && overrideReads === 2) return [{ id: 'grant-1' }];
            return [];
          }
          if (table === mailWorkspaces) return workspace ? [workspace] : [];
          if (table === auditEvents) return auditExists ? [{ id: 'audit-1' }] : [];
          return [];
        },
      };
      return query;
    };

    tx = {
      select: jest.fn(() => selectQuery()),
      insert: jest.fn((table: unknown) => ({
        values: jest.fn((values: Record<string, unknown>) => {
          if (table === tenantEntitlementOverrides) {
            insertedGrants.push(values);
            grantExists = true;
            return Promise.resolve();
          }
          if (table === auditEvents) {
            insertedAudits.push(values);
            auditExists = true;
            return Promise.resolve();
          }
          if (table === mailWorkspaces) {
            workspace = { id: 'workspace-1', ...values };
            insertedWorkspaces.push(values);
            return { returning: async () => [workspace] };
          }
          throw new Error('Unexpected insert table');
        }),
      })),
      update: jest.fn((table: unknown) => ({
        set: jest.fn((values: Record<string, unknown>) => ({
          where: jest.fn(() => ({
            returning: async () => {
              if (table !== mailWorkspaces || !workspace) throw new Error('Unexpected workspace update');
              workspaceUpdates.push(values);
              workspace = { ...workspace, ...values };
              return [workspace];
            },
          })),
        })),
      })),
    };

    mockTransaction.mockImplementation(async (work: (transaction: unknown) => Promise<unknown>) => work(tx));
  });

  it('creates the internal grant and workspace and records who provisioned them', async () => {
    await bootstrapFirstPartyMailWorkspace('mkety');

    expect(insertedGrants).toEqual([
      expect.objectContaining({
        tenantId: 'reserved-tenant',
        entitlementKey: 'workspace.mail',
        effect: 'grant',
        source: 'mail:first-party-internal',
        actorUserId: 'operator-1',
      }),
    ]);
    expect(insertedWorkspaces).toEqual([
      expect.objectContaining({
        tenantId: 'reserved-tenant',
        status: 'active',
        planKey: 'mail-internal-custom',
        enabledByUserId: 'operator-1',
      }),
    ]);
    expect(insertedAudits).toEqual([
      expect.objectContaining({
        tenantId: 'reserved-tenant',
        actorId: null,
        action: 'mail.first_party_workspace.bootstrapped',
        entityType: 'mail_workspace',
        entityId: 'workspace-1',
        metadata: expect.objectContaining({ actorUserId: 'operator-1', tenantSlug: 'mkety-ops' }),
      }),
    ]);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('does not write or re-audit when the internal workspace is provisioned already', async () => {
    grantExists = true;
    auditExists = true;
    workspace = {
      id: 'workspace-1',
      tenantId: 'reserved-tenant',
      status: 'active',
      planKey: 'mail-internal-custom',
    };

    await bootstrapFirstPartyMailWorkspace('mkety');

    expect(insertedGrants).toHaveLength(0);
    expect(insertedWorkspaces).toHaveLength(0);
    expect(workspaceUpdates).toHaveLength(0);
    expect(insertedAudits).toHaveLength(0);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('does not grant or create a workspace when Mail is explicitly denied', async () => {
    denyExists = true;

    await expect(bootstrapFirstPartyMailWorkspace('mkety')).rejects.toThrow(
      'Mail is explicitly denied for the reserved tenant',
    );

    expect(insertedGrants).toHaveLength(0);
    expect(insertedWorkspaces).toHaveLength(0);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('repairs a missing audit event on retry after the workspace already exists', async () => {
    grantExists = true;
    workspace = {
      id: 'workspace-1',
      tenantId: 'reserved-tenant',
      status: 'active',
      planKey: 'mail-internal-custom',
    };

    await bootstrapFirstPartyMailWorkspace('mkety');

    expect(insertedGrants).toHaveLength(0);
    expect(insertedWorkspaces).toHaveLength(0);
    expect(insertedAudits).toEqual([
      expect.objectContaining({
        tenantId: 'reserved-tenant',
        actorId: null,
        action: 'mail.first_party_workspace.bootstrapped',
        entityId: 'workspace-1',
        metadata: expect.objectContaining({ actorUserId: 'operator-1', reconciled: true }),
      }),
    ]);
  });

});
