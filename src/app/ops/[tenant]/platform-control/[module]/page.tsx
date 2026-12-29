import { StudioMediaPolicyOpsPanel } from '@/features/ai-runtime/components/StudioMediaPolicyOpsPanel';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { WorkspaceSpeechOpsPanel } from '@/features/ai-runtime/components/WorkspaceSpeechOpsPanel';
import { AiCommercialControlPanel } from '@/features/ai-runtime/components/AiCommercialControlPanel';
import { getAiCommercialControlOverview } from '@/features/ai-runtime/server/commercial-admin-queries';
import { reviewSharedRuntimeAlert, saveSharedRuntimeControl, saveWorkspaceResearchQuota } from '@/features/ai-runtime/server/shared-runtime-control-operator';
import { StudioVideoRequestOpsPanel } from '@/features/ai-runtime/components/StudioVideoRequestOpsPanel';
import { createStudioVideoApprovals } from '@/features/ai-runtime/server/studio-video-approvals';
import { approveStudioVideoPolicy, setStudioVideoPolicyEnabled } from '@/features/ai-runtime/server/studio-video-operator';
import { approveStudioImageRoute, setStudioImageRouteEnabled } from '@/features/ai-runtime/server/studio-image-operator';
import { approveStudioLanguageRoute, setStudioLanguageRouteEnabled } from '@/features/ai-runtime/server/studio-language-operator';
import { createStudioSpeechConnections } from '@/features/ai-runtime/server/studio-speech-connections';
import { approveStudioSpeechRoute, disableStudioSpeechConnection, saveStudioSpeechConnection, setStudioSpeechRouteEnabled } from '@/features/ai-runtime/server/studio-speech-operator';
import { ENTERPRISE_AI_CONTRACT_ENTITLEMENTS } from '@/features/ai-runtime/server/enterprise-contract-entitlements';
import {
  createEnterpriseAiContractVersion,
  listEnterpriseAiContracts,
  listEnterpriseAiCustomerWorkspaces,
} from '@/features/ai-runtime/server/enterprise-contracts';
import { DeploymentApprovalQueue } from '@/features/deploy/components/DeploymentApprovalQueue';
import { getDeploymentApprovalQueue } from '@/features/deploy/server/request-queries';
import { DomainResellerControlPanel } from '@/features/domains/components/DomainResellerControlPanel';
import { getDomainResellerConnections } from '@/features/domains/server/reseller-admin-actions';
import { FirstPartyMailCutoverPanel } from '@/features/mail/components/FirstPartyMailCutoverPanel';
import { FirstPartySmtpCredentialForm } from '@/features/mail/components/FirstPartySmtpCredentialForm';
import { MailDeliveryDiagnosticsPanel } from '@/features/mail/components/MailDeliveryDiagnosticsPanel';
import { MailEnterpriseOffersPanel } from '@/features/mail/components/MailEnterpriseOffersPanel';
import { bootstrapFirstPartyMailWorkspace, createMailPlanVersion, reconcileMailCatalog, updateMailDomainOperations, updateMailWorkspaceOperations } from '@/features/mail/server/admin-actions';
import { getMailOperationsOverview } from '@/features/mail/server/admin-queries';
import { listMediaTenantLinks, saveMediaTenantLink } from '@/features/media/server/links';
import { PaymentSettingsForm } from '@/features/payments/components/PaymentSettingsForm';
import { getMketyFlutterwaveProviderConfig, getMketyPaymentProviderStatuses } from '@/features/payments/provider-availability';
import { getMketyPaymentSettings } from '@/features/payments/settings';

import { defaultAppExperience } from '@/features/platform-app-experience/defaults';
import { getPublishedAppExperience , getPublishedControlCenterModule } from '@/features/platform-app-experience/server/queries';
import { PlatformContentDraftForm } from '@/features/platform-content/components/admin/PlatformContentDraftForm';
import { requirePlatformControlAccess } from '@/features/platform-content/server/authorization';
import { getEditorialDraft } from '@/features/platform-content/server/editorial-drafts';
import { StudioAgreementOpsPanel } from '@/features/product-contracts/components/StudioAgreementOpsPanel';
import { reviewStudioRetirement } from '@/features/product-contracts/server/studio-retirement-operator';
import { readStudioRetentionOverview } from '@/features/product-contracts/server/studio-retention-overview';
import { grantManualTenantCredits } from '@/features/usage-credits/server/admin-actions';
import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/components/ui';
import { db } from '@/shared/db/cloudflare';
import { withRequestDatabase } from '@/shared/db/request';
import { studioImageRoutes, studioLanguageRoutes, studioSpeechRoutes } from '@/shared/db/schema';
import { formatProviderUsdMicros, readScopedCostAlerts, readSharedCapabilityCostOverview } from '@/shared/infrastructure/shared-capability-cost-overview';
import { readSharedJobTelemetry } from '@/shared/infrastructure/shared-job-telemetry';
import { createSharedRuntimeAlertReviews } from '@/shared/infrastructure/shared-runtime-alert-reviews';
import { createSharedRuntimeControls, sharedScopedControlsEnabled } from '@/shared/infrastructure/shared-runtime-controls';
import { WorkspaceOriginalRetentionPanel } from '@/features/projects/workspaces/ai/WorkspaceOriginalRetentionPanel';
import { createWorkspaceResearchQuotas } from '@/features/projects/server/workspace-research-quota';
import { requirePermission } from '@/shared/lib/permissions';
import { getTenantBySlug } from '@/shared/lib/tenant';

interface PlatformControlModulePageProps {
  params: Promise<{ tenant: string; module: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

const protectedActionsByModule: Record<string, string[]> = {
  'public-site-docs': ['Edit public pages', 'Publish docs articles', 'Manage navigation', 'Update pricing display'],
  'app-experience': ['Edit dashboard copy', 'Manage workspace cards', 'Control onboarding text', 'Update quick links'],
  'plans-entitlements': ['Manage plan presentation', 'Review entitlement mappings', 'Control feature visibility', 'Set usage display rules'],
  'billing-ledger': ['View ledger history', 'Create controlled adjustments', 'Review refunds', 'Audit credit grants'],
  'ai-operations': ['Review cost protection', 'Manage safe limits', 'Create future rate versions', 'Emergency-disable inference'],
  'mail-operations': ['Reconcile Mail plans', 'Operate tenant Mail state', 'Manage domain sending/routing', 'Review Mail readiness'],
  'media-connector': ['Link verified Media workspaces', 'Suspend or disconnect links', 'Review external workspace references', 'Preserve standalone Media billing'],
  'deployments-domains': ['Review pending candidate requests', 'Approve one execution', 'Reject unsafe requests', 'Inspect deployment history'],
  'domains-routing': [
    'Monitor mkety.com public website routing',
    'Monitor app.mkety.com platform routing',
    'Monitor api.mkety.com API routing',
    'Confirm origin.mkety.com infrastructure-only routing',
    'Review *.mkety.app customer deployment hostnames',
    'Approve custom hostname verification flows',
  ],
  'auth-gateway': ['View JWKS status', 'Review product audiences', 'Inspect access issuance outcomes', 'Prepare key rotation actions'],
  'security-audit': ['View audit events', 'Review role changes', 'Inspect session/security activity', 'Monitor sensitive operations'],
};

const enterpriseAiEntitlementHelp: Record<string, string> = {
  'workspace.ai.enterprise': 'Required base Enterprise AI product access.',
  'ai.api': 'Developer/API access for this customer.',
  'ai.byok': 'Allow the customer to connect and pay for an approved external AI provider with their own credentials.',
  'ai.private_model': 'Allow a dedicated/private model route agreed for this customer.',
  'ai.channel.website': 'Website chat/assistant channel.',
  'ai.channel.telegram': 'Telegram bot/channel integration.',
  'ai.channel.whatsapp': 'WhatsApp Business integration.',
  'ai.channel.instagram': 'Instagram Direct integration.',
  'ai.channel.facebook_messenger': 'Facebook Messenger integration.',
  'ai.channel.slack': 'Slack integration.',
  'ai.channel.discord': 'Discord integration.',
  'ai.channel.linkedin_page': 'LinkedIn Page/community integration.',
  'ai.channel.microsoft_teams': 'Microsoft Teams workflow/outbound integration.',
  'ai.channel.custom_webhook': 'Custom webhook/API channel.',
  'ai.whitelabel': 'Customer branding/login presentation and eligible custom hostname.',
  'ai.domain.purchase': 'Allow domain purchase/managed domain workflow when commercially agreed.',
  'ai.provider.gemini': 'Explicit Gemini provider entitlement where needed.',
  'ai.provider.anthropic': 'Reserved provider entitlement; select only when the corresponding provider path is actually configured and approved.',
};

async function withAdminTimeout<T>(promise: Promise<T>, fallback: T, ms = 5000): Promise<T> {
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
    ]);
  } catch (error) {
    console.error('[platform-control:read-fallback]', error);
    return fallback;
  }
}

async function renderPlatformControlModulePage({ params, searchParams }: PlatformControlModulePageProps) {
  const { tenant, module: routeModuleKey } = await params;
  const query = searchParams ? await searchParams : {};
  const adminStatus = typeof query.adminStatus === 'string' ? query.adminStatus : null;
  const adminAction = typeof query.adminAction === 'string' ? query.adminAction : null;
  const adminMessage = typeof query.adminMessage === 'string' ? query.adminMessage : null;
  const adminReference = typeof query.adminReference === 'string' ? query.adminReference : null;
  const mailCutoverFeedback = typeof query.mailCutoverError === 'string' ? query.mailCutoverError : null;
  const testRoutes = typeof query.testRoutes === 'string' ? query.testRoutes : null;
  const testRoutesRemoved = typeof query.testRoutesRemoved === 'string' ? query.testRoutesRemoved : null;
  await requirePlatformControlAccess(tenant);

  const moduleAliases: Record<string, string> = {
    plans: 'plans-entitlements',
    billing: 'billing-ledger',
    security: 'security-audit',
    mail: 'mail-operations',
    media: 'media-connector',
  };
  const moduleKey = moduleAliases[routeModuleKey] ?? routeModuleKey;
  const controlModule = await getPublishedControlCenterModule(moduleKey);

  if (!controlModule) {
    notFound();
  }

  const actions = protectedActionsByModule[controlModule.key] ?? ['Review configuration', 'Manage approved settings'];
  const isAppExperience = controlModule.key === 'app-experience';
  const isDeployments = controlModule.key === 'deployments-domains';
  const isPayments = controlModule.key === 'payments';
  const isMailOperations = controlModule.key === 'mail-operations';
  const isBillingLedger = controlModule.key === 'billing-ledger';
  const isAiOperations = controlModule.key === 'ai-operations';
  const isMediaConnector = controlModule.key === 'media-connector';
  const isDomainsRouting = controlModule.key === 'domains-routing';
  let deploymentApprovalRows = null;
  let paymentSettings = null;
  let paymentReadiness = { nowpayments: false, flutterwave: false, kora: false };
  let mailOperations = null;
  let aiCommercialOverview = null;
  let sharedCapabilityCosts = null;
  let studioRetention = null;
  let studioRoutes = null;
  let imageRoutes = null;
  let videoApprovals = null;
  let speechRoutes = null;
  let speechConnections = null;
  let runtimeControls = null;
  let researchQuotas = null;
  let researchQuotaHistory = null;
  let runtimeControlHistory = null;
  let scopedCostAlerts = null;
  let alertReviews = null;
  let sharedJobTelemetry = null;
  let enterpriseAiContracts = null;
  let enterpriseAiCustomerWorkspaces = null;
  let mediaLinks = null;
  let domainResellerConnections = null;

  if (isDeployments) {
    await requirePermission(tenant, 'platform:deployments');
    const tenantRecord = await getTenantBySlug(tenant);
    if (!tenantRecord) notFound();
    deploymentApprovalRows = await withAdminTimeout(getDeploymentApprovalQueue(tenantRecord.id), []);
  }

  if (isPayments) {
    await requirePermission(tenant, 'platform:billing');
    paymentSettings = await withAdminTimeout(getMketyPaymentSettings(), null);
    const statuses = getMketyPaymentProviderStatuses({
      nowpayments: {
        apiKey: process.env.NOWPAYMENTS_API_KEY,
        ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET,
      },
      flutterwave: {
        brokerSecret: process.env.FLUTTERWAVE_CHECKOUT_BROKER_SECRET,
        ...getMketyFlutterwaveProviderConfig(paymentSettings?.flutterwave.fxRates),
      },
      kora: { publicKey: process.env.KORA_PUBLIC_KEY, secretKey: process.env.KORA_SECRET_KEY },
    });
    paymentReadiness = Object.fromEntries(
      statuses.map(({ provider, ready }) => [provider, ready]),
    ) as typeof paymentReadiness;
  }

  if (isMailOperations) {
    await requirePermission(tenant, 'platform:plans');
    mailOperations = await withAdminTimeout(getMailOperationsOverview(), null);
  }

  if (isAiOperations) {
    await requirePermission(tenant, 'platform:plans');
    [aiCommercialOverview, enterpriseAiContracts, enterpriseAiCustomerWorkspaces, sharedCapabilityCosts, studioRetention, studioRoutes, imageRoutes, speechRoutes, speechConnections, runtimeControls, runtimeControlHistory, researchQuotas, researchQuotaHistory, videoApprovals] = await Promise.all([
      withAdminTimeout(getAiCommercialControlOverview(), null),
      withAdminTimeout(listEnterpriseAiContracts(), []),
      withAdminTimeout(listEnterpriseAiCustomerWorkspaces(tenant), []),
      withAdminTimeout(readSharedCapabilityCostOverview(db), null),
      withAdminTimeout(readStudioRetentionOverview(db), null),
      withAdminTimeout(db.select().from(studioLanguageRoutes).orderBy(studioLanguageRoutes.rateVersion), null),
      withAdminTimeout(db.select().from(studioImageRoutes).orderBy(studioImageRoutes.rateVersion), null),
      withAdminTimeout(db.select().from(studioSpeechRoutes).orderBy(studioSpeechRoutes.rateVersion), null),
      withAdminTimeout(createStudioSpeechConnections(db).list(), null),
      withAdminTimeout(createSharedRuntimeControls(db).list(), null),
      withAdminTimeout(createSharedRuntimeControls(db).history(), null),
      withAdminTimeout(createWorkspaceResearchQuotas(db).list(), null),
      withAdminTimeout(createWorkspaceResearchQuotas(db).history(), null),
      withAdminTimeout(createStudioVideoApprovals(db).list(), null),
    ]);
    sharedJobTelemetry = await withAdminTimeout(readSharedJobTelemetry(db), null);
    if (runtimeControls !== null) scopedCostAlerts = await withAdminTimeout(readScopedCostAlerts(db, runtimeControls), null);
    alertReviews = await withAdminTimeout(createSharedRuntimeAlertReviews(db).list(), null);
  }

  if (isMediaConnector) {
    await requirePermission(tenant, 'platform:plans');
    mediaLinks = await withAdminTimeout(listMediaTenantLinks(), []);
  }

  if (isDomainsRouting) {
    await requirePermission(tenant, 'platform:deployments');
    domainResellerConnections = await withAdminTimeout(getDomainResellerConnections(), []);
  }
  const currentAppExperience = isAppExperience ? await getPublishedAppExperience() : null;

  return (
    <div className="space-y-8">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Link className="hover:text-foreground hover:underline" href={`/ops/${tenant}/platform-control`}>
          Control Center
        </Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className="font-medium text-foreground">{controlModule.label}</span>
      </nav>
      {adminStatus === 'saved' ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-sm">
          Saved successfully{adminAction ? ` · ${adminAction}` : ''}.
        </div>
      ) : null}
      {adminStatus === 'error' ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <p className="font-semibold">Admin action failed{adminAction ? ` · ${adminAction}` : ''}</p>
          <p className="mt-1">{adminMessage ?? 'The operation failed. Retry once or use the action reference for diagnosis.'}</p>
          {adminReference ? <p className="mt-1 font-mono text-xs">Reference: {adminReference}</p> : null}
        </div>
      ) : null}

      <div>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm font-semibold uppercase tracking-[0.25em] text-primary">Platform Control Center</p>
          <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium text-muted-foreground">{controlModule.status}</span>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">{controlModule.domain}</span>
        </div>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-foreground">{controlModule.label}</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">{controlModule.description}</p>
      </div>

      {isAppExperience && (
        <PlatformContentDraftForm
          tenant={tenant}
          area="app-experience"
          entityType="app_experience"
          entityKey="production"
          title="App experience draft"
          description="Validate dashboard, workspace, and Platform Control Center configuration through the server-side Mkety app-experience boundary."
          defaultPayload={await getEditorialDraft(tenant, { area: 'app-experience', entityType: 'app_experience', entityKey: 'production' }) ?? currentAppExperience ?? defaultAppExperience}
        />
      )}

      {isDeployments && deploymentApprovalRows ? (
        <DeploymentApprovalQueue rows={deploymentApprovalRows} tenantSlug={tenant} />
      ) : null}

      {isPayments && paymentSettings ? (
        <PaymentSettingsForm
          tenant={tenant}
          settings={paymentSettings}
          readiness={paymentReadiness}
        />
      ) : null}


      {isBillingLedger ? (
        <Card className="rounded-2xl border-primary/20">
          <CardHeader>
            <CardTitle>Manual bonus / goodwill credits</CardTitle>
            <CardDescription>
              Grant non-cash product credits without recording a payment or changing the customer's contract. Every grant is tenant-scoped, reasoned, actor-attributed and idempotent in the immutable credit ledger.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form action={grantManualTenantCredits.bind(null, tenant)} className="grid gap-4 lg:grid-cols-2">
              <input name="idempotencyKey" type="hidden" value={crypto.randomUUID()} />
              <label className="text-sm font-medium">
                Customer workspace slug
                <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" name="targetTenantSlug" placeholder="customer-workspace" required />
              </label>
              <label className="text-sm font-medium">
                Credits to grant
                <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" inputMode="numeric" min={1} name="credits" type="number" required />
                <span className="mt-1 block text-xs font-normal text-muted-foreground">These are product credits only. This does not create a settlement, invoice payment, subscription renewal or cash balance.</span>
              </label>
              <label className="text-sm font-medium lg:col-span-2">
                Reason
                <textarea className="mt-1 w-full rounded-lg border bg-background px-3 py-2" maxLength={500} minLength={5} name="reason" placeholder="Goodwill extension while customer completes current billing period" rows={3} required />
              </label>
              <ConfirmSubmitButton
                className="w-fit rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground lg:col-span-2"
                confirmMessage="Grant these zero-dollar product credits to the specified customer? This will create an immutable manual_grant ledger entry and cannot be disguised as a payment."
              >
                Grant bonus credits
              </ConfirmSubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader>
            <CardTitle>Shared AI provider cost monitoring</CardTitle>
            <CardDescription>
              Workspace and Studio capability ledgers only. Monitoring does not stop funded requests.
              Known cumulative estimates and held exposure are separate from verified supplier bills.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {sharedCapabilityCosts ? (
              <div className="grid gap-4 md:grid-cols-2">
                {([
                  ['AI Workspace', sharedCapabilityCosts.workspace],
                  ['Studio', sharedCapabilityCosts.studio],
                ] as const).map(([name, cost]) => (
                  <div key={name} className="rounded-xl border p-4 space-y-2">
                    <p className="font-semibold">{name}</p>
                    <p className="text-sm">Settled estimate: {formatProviderUsdMicros(cost.settledUsdMicros)}</p>
                    <p className="text-sm">Outstanding exposure: {formatProviderUsdMicros(cost.heldUsdMicros)}</p>
                    <p className="text-sm">Unresolved operations: {cost.unresolvedRows}</p>
                    <p className="text-sm">Missing or invalid cost evidence: {cost.reviewRows}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Cost overview unavailable. No zero-cost assumption.</p>
            )}
            <p className="mt-4 text-sm text-muted-foreground">
              Supplier reconciliation, period filters and resource allocation telemetry are pending. Scoped cost alerts below are informational only.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader>
            <CardTitle>Scoped processing controls</CardTitle>
            <CardDescription>Only the selected tenant and product. No default restriction, no platform-wide cost stop. Enforcement flag: {sharedScopedControlsEnabled() ? 'Enabled' : 'Disabled'}.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {runtimeControls === null ? <p>Scoped policies unavailable.</p> : runtimeControls.length === 0 ? <p>No configured restrictions.</p> : runtimeControls.map((policy) => (
              <div key={policy.id} className="rounded-xl border p-3 text-sm">
                <p>{policy.tenantId} · {policy.product} · version {policy.version}</p>
                <p>{policy.paused ? 'Paused' : 'Available'} · {policy.requestsPerMinute === null ? 'No request-rate override' : policy.requestsPerMinute + ' dispatches/minute'}</p>
                <p>Monitoring threshold: {policy.alertUsdMicros === null ? 'Not set' : formatProviderUsdMicros(policy.alertUsdMicros.toString())}</p>
              </div>
            ))}
            <div className="space-y-2">
              <p className="font-medium">Shared job telemetry</p>
              <p className="text-xs text-muted-foreground">Read-only database state; due deliveries and expired leases are subsets, not additional jobs.</p>
              {sharedJobTelemetry === null ? <p>Job telemetry unavailable.</p> : sharedJobTelemetry.length === 0 ? <p>No shared jobs recorded.</p> : sharedJobTelemetry.map((job) => (
                <div key={job.product} className="rounded border p-2 text-sm">
                  <p>{job.product}</p>
                  <p>Queued {job.queued} · Due {job.deliveryDue} · Leased {job.leased} · Expired {job.expiredLeases}</p>
                  <p>Reconcile {job.reconcile} · Completed {job.completed} · Failed {job.failed} · Unknown {job.unknown}</p>
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <p className="font-medium">Cumulative scoped cost alerts</p>
              <p className="text-xs text-muted-foreground">Known settled estimates plus held exposure; not supplier bills. No automatic pause, dispatch denial or customer charge.</p>
              {scopedCostAlerts === null ? <p>Alert evaluation unavailable.</p> : scopedCostAlerts.length === 0 ? <p>No monitoring thresholds configured.</p> : scopedCostAlerts.map((alert) => (
                <div key={alert.tenantId + ':' + alert.product} className="rounded border p-2 text-sm">
                  <p>{alert.tenantId} · {alert.product} · {alert.status}</p>
                  <p>Settled {formatProviderUsdMicros(alert.settledUsdMicros)} · Held {formatProviderUsdMicros(alert.heldUsdMicros)} · Threshold {formatProviderUsdMicros(alert.thresholdUsdMicros)}</p>
                  <p>Unknown cost evidence: {alert.reviewRows}</p>
                  {alert.status !== 'below-threshold' && runtimeControls?.filter((policy) => policy.tenantId === alert.tenantId && policy.product === alert.product).map((policy) => (
                    <form key={policy.id} action={reviewSharedRuntimeAlert.bind(null, tenant, policy.id, policy.version, alert.status)}>
                      <ConfirmSubmitButton confirmMessage="Record the current server-verified alert for review? No processing or billing change.">Record alert review</ConfirmSubmitButton>
                    </form>
                  ))}
                </div>
              ))}
            </div>
            <div className="space-y-2">
              <p className="font-medium">Recent recorded alert reviews (Ops only)</p>
              {alertReviews === null ? <p>Alert history unavailable.</p> : alertReviews.length === 0 ? <p>No recorded reviews.</p> : alertReviews.map((review) => (
                <div key={review.id} className="rounded border p-2 text-xs">
                  <p>{review.reviewedAt.toISOString()} · {review.tenantId} · {review.product} · policy {review.policyVersion} · {review.status} · {review.actor}</p>
                  <pre className="overflow-auto">{JSON.stringify(review.evidence, null, 2)}</pre>
                </div>
              ))}
            </div>
            <div className="space-y-2 rounded-xl border p-4">
              <p className="font-medium">Workspace research allowances (UTC day)</p>
              <p className="text-xs text-muted-foreground">Default 60 attempts and 32 MB input allowance per tenant/day. URL retrieval reserves 256 KB. Failed attempts count. Saved text library defaults to 100 copies and 2 MB per tenant; original binary storage defaults to 20 files and 64 MB per tenant (pending and hidden files count); lowering limits blocks new copies, not access or deletion. Zero pauses research only; existing metered chat and provider cost monitoring are unchanged.</p>
              {researchQuotas === null ? <p>Research quotas unavailable.</p> : researchQuotas.map(row=><p key={row.tenantId} className="text-xs">{row.tenantId} · v{row.version} · {row.windowDay}: {row.usedRequests}/{row.maxRequests} attempts · {row.usedBytes}/{row.maxBytes} bytes · library limit {row.maxStoredFiles} copies / {row.maxStoredBytes} bytes · originals {row.maxOriginalFiles} files / {row.maxOriginalBytes} bytes</p>)}
              <form action={saveWorkspaceResearchQuota.bind(null,tenant)} className="space-y-2">
                <label className="block text-sm">Exact research quota JSON<textarea name="policy" required maxLength={4000} rows={4} className="w-full rounded border bg-background p-2 font-mono text-xs" placeholder={'{"tenantId":"<UUID>","expectedVersion":0,"maxRequests":60,"maxBytes":32000000,"maxStoredFiles":100,"maxStoredBytes":2000000,"maxOriginalFiles":20,"maxOriginalBytes":64000000,"reason":"Approved allowance"}'}/></label>
                <ConfirmSubmitButton confirmMessage="Change this tenant's research allowance? Usage is not reset.">Save audited research quota</ConfirmSubmitButton>
              </form>
              {process.env.MKETY_WORKSPACE_ORIGINAL_RETENTION_ADMIN_ENABLED==='true'?<WorkspaceOriginalRetentionPanel tenant={tenant}/>:null}
              {researchQuotaHistory?.map(event=><p key={event.id} className="text-xs">{event.tenantId} · v{event.version} · {event.actor} · {event.reason}</p>)}
            </div>
            <form action={saveSharedRuntimeControl.bind(null, tenant)} className="space-y-2 rounded-xl border p-4">
              <label className="block text-sm font-medium">Exact scoped policy JSON
                <textarea name="policy" required maxLength={4000} rows={6} className="mt-2 w-full rounded-lg border bg-background p-3 font-mono text-xs"
                  placeholder={'{"tenantId":"<UUID>","product":"ai-workspace","expectedVersion":0,"reason":"<approved operational reason>","policy":{"paused":false,"requestsPerMinute":null,"alertUsdMicros":null}}'} />
              </label>
              <p className="text-sm text-muted-foreground">Version 0 creates a policy. For changes use its displayed version. null removes an optional rate override or alert threshold. Cost threshold is monitoring only, never used in admission.</p>
              <ConfirmSubmitButton confirmMessage="Approve this scoped policy change? Only the specified tenant and product will be affected when enforcement is enabled.">Save audited scoped policy</ConfirmSubmitButton>
            </form>
            <p className="font-medium">Recent policy changes (Ops only)</p>
            {runtimeControlHistory === null ? <p>Audit history unavailable.</p> : runtimeControlHistory.map((event) => (
              <div key={event.id} className="border-t py-2 text-xs">
                <p>{event.createdAt.toISOString()} · {event.tenantId} · {event.product} · version {event.version} · {event.actor}</p>
                <p>{event.reason}</p>
                <pre className="overflow-auto">{JSON.stringify({ previous: event.previous, next: event.next }, null, 2)}</pre>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations && process.env.MKETY_WORKSPACE_VOICE_ADMIN_ENABLED === 'true' ? <WorkspaceSpeechOpsPanel tenant={tenant}/> : null}

      {isAiOperations && process.env.MKETY_STUDIO_MEDIA_POLICY_ADMIN_ENABLED === 'true' ? <StudioMediaPolicyOpsPanel tenant={tenant}/> : null}
      {isAiOperations && process.env.MKETY_STUDIO_CONTRACT_ADMIN_ENABLED === 'true' ? <StudioAgreementOpsPanel tenant={tenant}/> : null}

      {isAiOperations ? (
        <Card>
          <CardHeader>
            <CardTitle>Studio media retention review</CardTitle>
            <CardDescription>Rights and retention review only. No automatic deletion or storage mutation.</CardDescription>
          </CardHeader>
          <CardContent>
            {studioRetention ? (
              <div className="grid gap-2 text-sm md:grid-cols-2">
                <p>Indexed revisions: {studioRetention.totalRevisions}</p>
                <p>Retired revisions: {studioRetention.retiredRevisions}</p>
                <p>Storage deletion accepted (not permanent erasure): {studioRetention.storageDeleteAccepted}</p>
                <p>Without direct grant: {studioRetention.unreviewedRevisions}</p>
                <p>Derived revisions (separate lineage review): {studioRetention.derivedRevisions}</p>
                <p>Direct retention deadlines elapsed: {studioRetention.directRetentionReview}</p>
                <p>Revoked grants: {studioRetention.revokedGrants}</p>
                <p>Expired rights grants: {studioRetention.expiredRightsGrants}</p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Retention review unavailable.</p>
            )}
            <p className="mt-4 text-sm text-muted-foreground">
              Review all agreement grants, legal retention, job references and storage lifecycle before approving deletion.
            </p>
            {process.env.MKETY_STUDIO_RETIREMENT_REVIEW_ENABLED === 'true' ? (
              <form action={reviewStudioRetirement.bind(null, tenant)} className="mt-4 space-y-2 rounded-xl border p-4">
                <label className="block text-sm font-medium">Explicit generated-media retirement review JSON
                  <textarea name="review" className="mt-2 w-full rounded-lg border bg-background p-3 font-mono text-xs" rows={6} maxLength={6000} required />
                </label>
                <p className="text-sm text-muted-foreground">Exact tenantId, projectId, artifactId, revisionId, contractId, sha256, account, container, evidenceRef and legalAndDependencyReviewComplete: true required. Retirement stops reads but does not delete stored bytes.</p>
                <ConfirmSubmitButton confirmMessage="Retire only this reviewed expired generated revision?">Approve retirement</ConfirmSubmitButton>
              </form>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader>
            <CardTitle>Studio language routes and tariffs</CardTitle>
            <CardDescription>Immutable rate versions; new approvals are paused. Activation is separate from the Studio runtime flag. No global spending stop.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {studioRoutes === null ? <p>Route registry unavailable.</p> : studioRoutes.length === 0 ? <p>No approved Studio routes.</p> : studioRoutes.map((route) => (
              <div key={route.id} className="space-y-2 rounded-xl border p-4">
                <p className="font-semibold">{route.rateVersion} · {route.deployment} · {route.modelVersion}</p>
                <p className="text-sm">{route.resource} · Connection {route.connectionId} · {route.enabled ? 'Enabled' : 'Paused'}</p>
                <pre className="overflow-auto text-xs">{JSON.stringify(route.tariff, null, 2)}</pre>
                <form action={setStudioLanguageRouteEnabled.bind(null, tenant, route.id, !route.enabled)}>
                  <ConfirmSubmitButton confirmMessage={route.enabled ? 'Pause this Studio route?' : 'Enable this approved route? Live execution still requires separate runtime authorization.'}>
                    {route.enabled ? 'Pause' : 'Enable'}
                  </ConfirmSubmitButton>
                </form>
              </div>
            ))}
            <form action={approveStudioLanguageRoute.bind(null, tenant)} className="space-y-2 rounded-xl border p-4">
              <label className="block text-sm font-medium">Approved tariff policy JSON
                <textarea name="policy" className="mt-2 w-full rounded-lg border bg-background p-3 font-mono text-xs" rows={8} maxLength={12000} required
                  placeholder={'{"connectionId":"<UUID>","resource":"<resource>","deployment":"<deployment>","modelVersion":"<version>","rateVersion":"<rate-version>","tariff":{"input":{"minorPerUnit":"<rate>","providerUsdMicrosPerUnit":"<rate>"},"cachedInput":{},"output":{}}}'} />
              </label>
              <p className="text-sm text-muted-foreground">Input, cached input and output require separately approved customer minor-unit and provider USD-micro rates; optional nativeSearch adds maxRequests. Do not paste credentials.</p>
              <ConfirmSubmitButton confirmMessage="Approve this immutable Studio rate version in paused state?">Approve paused route</ConfirmSubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader>
            <CardTitle>Studio image routes and tariffs</CardTitle>
            <CardDescription>Independent, immutable rate versions and approved output sizes. Route approval does not authorize live processing.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {imageRoutes === null ? <p>Image registry unavailable.</p> : imageRoutes.length === 0 ? <p>No approved Studio image routes.</p> : imageRoutes.map((route) => (
              <div key={route.id} className="space-y-2 rounded-xl border p-4">
                <p className="font-semibold">{route.rateVersion} · {route.deployment} · {route.modelVersion}</p>
                <p className="text-sm">{route.resource} · Connection {route.connectionId} · {route.enabled ? 'Enabled' : 'Paused'}</p>
                <pre className="overflow-auto text-xs">{JSON.stringify({ tariff: route.tariff, sizes: route.sizes }, null, 2)}</pre>
                <form action={setStudioImageRouteEnabled.bind(null, tenant, route.id, !route.enabled)}>
                  <ConfirmSubmitButton confirmMessage={route.enabled ? 'Pause this Studio image route?' : 'Enable this approved image route? Live processing still requires separate authorization.'}>
                    {route.enabled ? 'Pause' : 'Enable'}
                  </ConfirmSubmitButton>
                </form>
              </div>
            ))}
            <form action={approveStudioImageRoute.bind(null, tenant)} className="space-y-2 rounded-xl border p-4">
              <label className="block text-sm font-medium">Approved image policy JSON
                <textarea name="policy" className="mt-2 w-full rounded-lg border bg-background p-3 font-mono text-xs" rows={8} maxLength={12000} required
                  placeholder={'{"connectionId":"<UUID>","resource":"<resource>","deployment":"<deployment>","modelVersion":"<version>","rateVersion":"<rate-version>","tariff":{"inputText":{},"cachedInputText":{},"inputImage":{},"cachedInputImage":{},"outputImage":{}},"sizes":{"1:1":{"dimensions":"<width>x<height>","maxOutputTokens":"<approved integer>"}}}'} />
              </label>
              <p className="text-sm text-muted-foreground">Each meter requires approved minorPerUnit and providerUsdMicrosPerUnit decimal strings. Output bounds must be verified for the selected deployment and size. Do not paste credentials. No platform-wide spending stop.</p>
              <ConfirmSubmitButton confirmMessage="Approve this immutable image policy in paused state?">Approve paused image route</ConfirmSubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader><CardTitle>Studio LTX agreement approvals</CardTitle><CardDescription>Paused by default. No GPU provisioning or inference action. Review exact model and image digests, license eligibility, downstream terms, acceptable-use policy, provenance, trade compliance and runtime evidence before approval.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            {process.env.MKETY_STUDIO_VIDEO_REQUESTS_ENABLED==='true'?<StudioVideoRequestOpsPanel tenant={tenant}/>:null}
            {videoApprovals === null ? <p>Approvals unavailable.</p> : videoApprovals.map(row=><div key={row.id} className="rounded border p-3 text-sm">
              <p>Agreement {row.contractId} · project {row.projectId} · route {row.routeId}</p>
              <p>{row.enabled ? 'Enabled' : 'Paused'} · reviewed by {row.approvedBy}</p>
              <form action={setStudioVideoPolicyEnabled.bind(null,tenant,row.id,!row.enabled)}>
                <ConfirmSubmitButton confirmMessage={row.enabled?'Pause this agreement video policy?':'Enable only this reviewed agreement policy? The runtime feature gate is separate.'}>{row.enabled?'Pause':'Enable'}</ConfirmSubmitButton>
              </form>
            </div>)}
            <form action={approveStudioVideoPolicy.bind(null,tenant)} className="space-y-2">
              <label className="block text-sm font-medium">Exact reviewed approval JSON<textarea name="policy" required rows={10} maxLength={12000} className="w-full rounded border bg-background p-3 font-mono text-xs"
                placeholder={'{"contractId":"<UUID>","projectId":"<UUID>","termsSha256":"<SHA256>","policy":{"routeId":"<UUID>","model":"LTX-2.5","codeRevision":"<SHA>","imageDigest":"sha256:<SHA256>","weightsManifestSha256":"<SHA256>","licenseEvidenceRef":"<review>","licenseExpiresAt":"<ISO date>","pipelineVersion":"<version>","rateVersion":"<rate>","modes":["text"],"maxDurationMs":5000,"maxAllocatedSeconds":120,"minorPerGpuSecond":"<approved>","usdMicrosPerGpuSecond":"<approved>","minReplicas":0,"maxReplicas":1,"accelerator":"a100"},"license":{"basis":"reviewed-community-eligibility","licenseSha256":"<SHA256>","acceptableUseSha256":"<SHA256>","eligibilityEvidenceRef":"<review>","downstreamTermsEvidenceRef":"<review>","provenanceEvidenceRef":"<review>","tradeComplianceEvidenceRef":"<review>","runtimeAcceptanceEvidenceRef":"<review>"}}'}/></label>
              <ConfirmSubmitButton confirmMessage="Record the exact reviewed evidence in paused state? This does not itself establish license rights.">Approve paused video policy</ConfirmSubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {isAiOperations ? (
        <Card>
          <CardHeader><CardTitle>Studio Speech routes and tariffs</CardTitle>
            <CardDescription>Separate immutable character or whole-second PCM profiles; no live processing authorization.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2 rounded-xl border p-4">
              <p className="font-semibold">Encrypted Speech connections (Studio only)</p>
              {speechConnections === null ? <p>Connections unavailable.</p> : speechConnections.map((connection) => (
                <div key={connection.id} className="rounded border p-2 text-sm">
                  <p>{String(connection.metadata.resource ?? '')} · {String(connection.metadata.region ?? '')} · {connection.status}</p>
                  <p>Connection ID: {connection.id}</p>
                  {connection.status === 'active' ? (
                    <form action={disableStudioSpeechConnection.bind(null, tenant, connection.id)}>
                      <ConfirmSubmitButton confirmMessage="Disable this Studio Speech connection?">Disable</ConfirmSubmitButton>
                    </form>
                  ) : null}
                </div>
              ))}
              <form action={saveStudioSpeechConnection.bind(null, tenant)} className="space-y-2">
                <label className="block text-sm">Connection ID (only for same-resource key rotation)
                  <input name="connectionId" className="mt-1 w-full rounded border bg-background p-2" />
                </label>
                <label className="block text-sm">Resource name
                  <input name="resource" required className="mt-1 w-full rounded border bg-background p-2" />
                </label>
                <label className="block text-sm">Region
                  <input name="region" required className="mt-1 w-full rounded border bg-background p-2" />
                </label>
                <label className="block text-sm">Speech key (encrypted, never displayed)
                  <input name="apiKey" type="password" autoComplete="new-password" required className="mt-1 w-full rounded border bg-background p-2" />
                </label>
                <ConfirmSubmitButton confirmMessage="Save this encrypted Studio-only connection?">Save connection</ConfirmSubmitButton>
              </form>
            </div>
            {speechRoutes === null ? <p>Speech registry unavailable.</p> : speechRoutes.map((route) => (
              <div key={route.id} className="space-y-2 rounded-xl border p-4">
                <p>{route.capability} · {route.rateVersion} · {route.enabled ? 'Enabled' : 'Paused'}</p>
                <pre className="overflow-auto text-xs">{JSON.stringify(route.policy, null, 2)}</pre>
                <form action={setStudioSpeechRouteEnabled.bind(null, tenant, route.id, !route.enabled)}>
                  <ConfirmSubmitButton confirmMessage="Change this Speech route's enabled state?">{route.enabled ? 'Pause' : 'Enable'}</ConfirmSubmitButton>
                </form>
              </div>
            ))}
            <form action={approveStudioSpeechRoute.bind(null, tenant)} className="space-y-2">
              <label className="block text-sm">Approved Speech policy JSON
                <textarea name="policy" className="mt-2 w-full rounded-lg border bg-background p-3 font-mono text-xs" rows={6} maxLength={12000} required />
              </label>
              <p className="text-sm text-muted-foreground">Specify connectionId, resource, region, modelVersion, rateVersion, minorPerUnit, providerUsdMicrosPerUnit, capability and profile. Standard ASCII synthesis also requires voice, locale and maxCharacters; whole-second PCM transcription requires maxSeconds. Do not paste credentials.</p>
              <ConfirmSubmitButton confirmMessage="Approve this paused Speech tariff?">Approve paused Speech route</ConfirmSubmitButton>
            </form>
          </CardContent>
        </Card>
      ) : null}
      {isAiOperations && aiCommercialOverview ? (
        <div className="space-y-6">
          <AiCommercialControlPanel tenant={tenant} overview={aiCommercialOverview} />
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Enterprise AI customer contracts</CardTitle>
              <CardDescription>
                Create a tenant-specific recurring contract. Saving a change creates a new immutable billing version; verified payment activates the subscription entitlement.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="rounded-xl border bg-muted/20 p-4 text-sm leading-6 text-muted-foreground">
                <p className="font-semibold text-foreground">How this contract works</p>
                <p className="mt-1">Monthly price is the customer's recurring commercial commitment. Included credits are usage credits granted each billing period after valid settlement. Funding mode controls how the customer funds that monthly commitment; it does not change the credit price or model rate card. The managed AI cost envelope is an internal ceiling for Mkety-paid provider cost, calculated as a percentage of verified customer funding. It does not reserve or remove that percentage from the customer's credit balance.</p>
                <p className="mt-2">Do not combine duplicate controls: use the contract for recurring price/capabilities, rate cards for how many credits model usage consumes, and the wallet/credit ledger for actual spendable credit balance.</p>
              </div>
              <form action={createEnterpriseAiContractVersion.bind(null, tenant)} className="grid gap-4 rounded-xl border p-4 lg:grid-cols-2">
                <label className="text-sm font-medium">
                  Customer workspace
                  <select className="mt-1 w-full rounded-lg border bg-background px-3 py-2" name="targetTenantId" required>
                    <option value="">Select an existing customer workspace</option>
                    {(enterpriseAiCustomerWorkspaces ?? []).map((workspace) => (
                      <option key={workspace.id} value={workspace.id}>
                        {workspace.name} · {workspace.slug}
                      </option>
                    ))}
                  </select>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Choose the existing Mkety customer workspace. The reserved operator workspace is excluded automatically.</span>
                </label>
                <label className="text-sm font-medium">
                  Contract name
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" name="name" placeholder="Customer Enterprise AI" />
                </label>
                <label className="text-sm font-medium">
                  Monthly price (USD)
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" inputMode="decimal" name="monthlyPriceUsd" pattern="\d{1,7}(?:\.\d{1,2})?" placeholder="100.00" required />
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">What the customer owes for one Enterprise AI billing period before any separately quoted setup fee.</span>
                </label>
                <label className="text-sm font-medium">
                  Included credits per billing period
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" inputMode="numeric" name="includedCredits" pattern="\d+" placeholder="Manual override only" />
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Normally calculated automatically from the internal commercial policy. Enter a value only when you intentionally disable automatic allocation.</span>
                </label>
                <label className="text-sm font-medium">
                  Credit allocation mode
                  <select className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="yes" name="autoIncludedCredits">
                    <option value="yes">Automatic — recommended</option>
                    <option value="no">Manual override</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Automatic mode calculates the allowance on the server from the versioned internal commercial policy.</span>
                </label>
                <label className="text-sm font-medium">
                  Funding mode
                  <select className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="full_period" name="fundingMode">
                    <option value="full_period">Full monthly payment</option>
                    <option value="prepaid_partial">Prepaid partial funding / top-ups</option>
                  </select>
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Choose full monthly payment for the simplest first customer. Partial funding is for contracts where the customer may fund the agreed monthly commitment in several verified payments.</span>
                </label>
                <label className="text-sm font-medium">
                  Minimum funding / top-up (USD)
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" inputMode="decimal" name="minimumFundingUsd" pattern="\d{1,7}(?:\.\d{1,2})?" placeholder="25.00" />
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Only meaningful for partial funding. It is the smallest verified top-up allowed until the remaining commitment is smaller.</span>
                </label>
                <label className="text-sm font-medium">
                  Setup fee (USD, optional)
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="0" inputMode="decimal" name="setupFeeUsd" pattern="\d{1,7}(?:\.\d{1,2})?" />
                </label>
                <label className="text-sm font-medium">
                  Managed AI cost envelope % <span className="text-xs text-muted-foreground">(internal only)</span>
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="15" inputMode="decimal" name="managedCostSharePercent" pattern="\d{1,3}(?:\.\d{1,2})?" required />
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">Internal Mkety-paid provider-cost ceiling. Example: 15% on $100 verified funding permits about $15 of managed provider cost for that billing period. It does not remove 15% of the customer's credits.</span>
                </label>
                <div className="rounded-xl border bg-muted/20 p-3 text-sm text-muted-foreground">
                  Unused funded credits remain available in the prepaid Mkety credit balance. This is fixed policy for the current pooled-credit ledger.
                </div>
                <details className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs leading-5 text-muted-foreground lg:col-span-2">
                  <summary className="cursor-pointer font-semibold text-foreground">Internal pricing policy — never customer-visible</summary>
                  <div className="mt-3 grid gap-4 sm:grid-cols-2">
                    <label className="text-sm font-medium text-foreground">
                      Operations / safety reserve %
                      <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="10" min={0} max={99.99} name="operationsReservePercent" step="0.01" type="number" />
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">Keeps part of the managed provider-cost envelope unallocated for retries, tools, rounding and operating variance.</span>
                    </label>
                    <label className="text-sm font-medium text-foreground">
                      Customer rate multiplier %
                      <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="100" min={100} max={1000} name="customerRateMultiplierPercent" step="0.01" type="number" />
                      <span className="mt-1 block text-xs font-normal text-muted-foreground">100% means Mkety usage rates start at the verified provider-cost basis. Increase only when the customer contract intentionally includes a higher internal usage-rate multiplier. This is internal only.</span>
                    </label>
                  </div>
                  <p className="mt-3">Provider cost envelope, reserve, provider pricing, rate multiplier and credit-unit conversion are confidential Mkety commercial controls. Customers see only their price/top-ups, credit balance, usage, available features and resulting Mkety model rates.</p>
                </details>
                <label className="text-sm font-medium lg:col-span-2">
                  Description
                  <textarea className="mt-1 w-full rounded-lg border bg-background px-3 py-2" maxLength={2000} name="description" rows={3} />
                </label>
                <div className="lg:col-span-2">
                  <p className="text-sm font-medium">Included capabilities</p>
                  <p className="mt-1 text-xs text-muted-foreground">Enterprise AI base access is always included. Add only capabilities covered by the customer contract.</p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {ENTERPRISE_AI_CONTRACT_ENTITLEMENTS.map((entitlement) => (
                      <label className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs" key={entitlement}>
                        <input defaultChecked={entitlement === 'workspace.ai.enterprise'} disabled={entitlement === 'workspace.ai.enterprise'} name={entitlement === 'workspace.ai.enterprise' ? undefined : 'entitlements'} type="checkbox" value={entitlement} />
                        <span><span className="font-mono">{entitlement}</span><span className="mt-1 block text-[11px] leading-4 text-muted-foreground">{enterpriseAiEntitlementHelp[entitlement] ?? 'Optional contracted capability.'}</span></span>
                      </label>
                    ))}
                  </div>
                </div>
                <ConfirmSubmitButton
                  className="w-fit rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground lg:col-span-2"
                  confirmMessage="Create this Enterprise AI contract version for the specified customer workspace? This creates a new immutable commercial version; verified payment is still required before access activates."
                >
                  Create contract version
                </ConfirmSubmitButton>
              </form>

              <div className="grid gap-3 lg:grid-cols-2">
                {(enterpriseAiContracts ?? []).length ? (enterpriseAiContracts ?? []).map((contract) => (
                  <div className="rounded-xl border p-4" key={contract.versionId}>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{contract.name}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{contract.tenant?.slug ?? 'Unknown tenant'} · version {contract.version}</p>
                      </div>
                      <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
                        {contract.currency} {(Number(contract.amountMinor) / 100).toFixed(2)}/mo
                      </span>
                    </div>
                    {contract.description ? <p className="mt-3 text-sm text-muted-foreground">{contract.description}</p> : null}
                    <div className="mt-3 grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                      <p>Funding: {contract.commercialPolicy.fundingMode === 'prepaid_partial' ? `partial · minimum ${(Number(contract.commercialPolicy.minimumFundingMinor) / 100).toFixed(2)}` : 'full monthly amount'}</p>
                      <p>Internal cost envelope: {(contract.commercialPolicy.managedCostShareBps / 100).toFixed(2)}%</p>
                      <p>Setup fee: USD {(Number(contract.commercialPolicy.setupFeeMinor) / 100).toFixed(2)}</p>
                      <p>Unused credits: {contract.commercialPolicy.creditRollover ? 'roll over' : 'period-bound'}</p>
                    </div>
                    {contract.tenant ? (
                      <div className="mt-4 space-y-2 rounded-lg border bg-muted/20 p-3">
                        <p className="text-xs font-semibold text-foreground">Customer agreement link</p>
                        <input
                          className="w-full rounded-lg border bg-background px-3 py-2 font-mono text-xs"
                          readOnly
                          value={`https://app.mkety.com/app/${contract.tenant.slug}/enterprise-ai`}
                        />
                        <div className="flex flex-wrap gap-2">
                          <a
                            className="rounded-lg border bg-background px-3 py-2 text-xs font-semibold"
                            href={`https://app.mkety.com/app/${contract.tenant.slug}/enterprise-ai`}
                            rel="noreferrer"
                            target="_blank"
                          >
                            Open agreement
                          </a>
                          <a
                            className="rounded-lg border bg-background px-3 py-2 text-xs font-semibold"
                            href={`mailto:?subject=${encodeURIComponent(`${contract.name} · Enterprise AI agreement`)}&body=${encodeURIComponent(`Your Enterprise AI agreement is ready. Sign in to review and pay: https://app.mkety.com/app/${contract.tenant.slug}/enterprise-ai`)}`}
                          >
                            Email agreement link
                          </a>
                        </div>
                        <p className="text-[11px] text-muted-foreground">The URL is durable and can be copied into any email, WhatsApp or customer message. Authentication is still required before contract or payment details are shown.</p>
                      </div>
                    ) : null}
                    {contract.tenant ? (
                      <details className="mt-4 rounded-lg border p-3">
                        <summary className="cursor-pointer text-sm font-semibold">Amend contract</summary>
                        <p className="mt-2 text-xs text-muted-foreground">Before payment, saving a new version cancels superseded unpaid checkouts. After payment, the paid period remains pinned to its original version and this amendment becomes the commercial version used for the next billing period.</p>
                        <form action={createEnterpriseAiContractVersion.bind(null, tenant)} className="mt-3 grid gap-3 sm:grid-cols-2">
                          <input name="targetTenantId" type="hidden" value={contract.tenant.id} />
                          <label className="text-xs font-medium">
                            Contract name
                            <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={contract.name} name="name" />
                          </label>
                          <label className="text-xs font-medium">
                            Monthly price (USD)
                            <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={(Number(contract.amountMinor) / 100).toFixed(2)} inputMode="decimal" name="monthlyPriceUsd" required />
                          </label>
                          <label className="text-xs font-medium">
                            Funding mode
                            <select className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={contract.commercialPolicy.fundingMode} name="fundingMode">
                              <option value="full_period">Full monthly payment</option>
                              <option value="prepaid_partial">Prepaid partial / top-ups</option>
                            </select>
                          </label>
                          <label className="text-xs font-medium">
                            Minimum partial funding (USD)
                            <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={(Number(contract.commercialPolicy.minimumFundingMinor) / 100).toFixed(2)} inputMode="decimal" name="minimumFundingUsd" />
                          </label>
                          <label className="text-xs font-medium">
                            Setup fee (USD)
                            <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={(Number(contract.commercialPolicy.setupFeeMinor) / 100).toFixed(2)} inputMode="decimal" name="setupFeeUsd" />
                          </label>
                          <label className="text-xs font-medium">
                            Managed cost envelope %
                            <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={(contract.commercialPolicy.managedCostShareBps / 100).toFixed(2)} inputMode="decimal" name="managedCostSharePercent" required />
                          </label>
                          <input name="autoIncludedCredits" type="hidden" value="yes" />
                          <input name="creditRollover" type="hidden" value={contract.commercialPolicy.creditRollover ? 'yes' : 'no'} />
                          <input name="operationsReservePercent" type="hidden" value={(contract.commercialPolicy.operationsReserveBps / 100).toFixed(2)} />
                          <input name="customerRateMultiplierPercent" type="hidden" value={(contract.commercialPolicy.customerRateMultiplierBps / 100).toFixed(2)} />
                          <label className="text-xs font-medium sm:col-span-2">
                            Description
                            <textarea className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue={contract.description ?? ''} maxLength={2000} name="description" rows={2} />
                          </label>
                          <div className="sm:col-span-2">
                            <p className="text-xs font-medium">Capabilities</p>
                            <div className="mt-2 grid gap-2 sm:grid-cols-2">
                              {ENTERPRISE_AI_CONTRACT_ENTITLEMENTS.map((entitlement) => (
                                <label className="flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px]" key={entitlement}>
                                  <input
                                    defaultChecked={entitlement === 'workspace.ai.enterprise' || contract.entitlements.includes(entitlement)}
                                    disabled={entitlement === 'workspace.ai.enterprise'}
                                    name={entitlement === 'workspace.ai.enterprise' ? undefined : 'entitlements'}
                                    type="checkbox"
                                    value={entitlement}
                                  />
                                  <span className="font-mono">{entitlement}</span>
                                </label>
                              ))}
                            </div>
                          </div>
                          <ConfirmSubmitButton
                            className="w-fit rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground sm:col-span-2"
                            confirmMessage="Create a new immutable Enterprise AI contract version? Any superseded unpaid checkout will be cancelled; an already-paid current period will keep its original terms."
                          >
                            Save amended version
                          </ConfirmSubmitButton>
                        </form>
                      </details>
                    ) : null}
                  </div>
                )) : <p className="text-sm text-muted-foreground">No Enterprise AI customer contracts configured yet.</p>}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {isMediaConnector && mediaLinks ? (
        <div className="space-y-6">
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Mkety Media tenant links</CardTitle>
              <CardDescription>
                Link an Mkety workspace to an existing standalone Media workspace. This stores only a non-secret reference; Media billing, invoices, credentials and runtime remain authoritative in Media.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <form action={saveMediaTenantLink.bind(null, tenant)} className="grid gap-4 rounded-xl border p-4 lg:grid-cols-2">
                <label className="text-sm font-medium">
                  Mkety workspace slug
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" name="targetTenantSlug" placeholder="customer-workspace" required />
                </label>
                <label className="text-sm font-medium">
                  Existing Media workspace reference
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" maxLength={255} name="externalWorkspaceRef" placeholder="Media workspace ID or canonical reference" required />
                </label>
                <label className="text-sm font-medium">
                  Link status
                  <select className="mt-1 w-full rounded-lg border bg-background px-3 py-2" defaultValue="linked" name="status">
                    <option value="linked">Linked</option>
                    <option value="suspended">Suspended</option>
                    <option value="disconnected">Disconnected</option>
                  </select>
                </label>
                <label className="text-sm font-medium">
                  Verification note
                  <input className="mt-1 w-full rounded-lg border bg-background px-3 py-2" maxLength={1000} name="note" placeholder="How the Media workspace ownership/link was verified" />
                </label>
                <button className="w-fit rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground lg:col-span-2">
                  Save Media link
                </button>
              </form>

              <div className="grid gap-3 lg:grid-cols-2">
                {mediaLinks.length ? mediaLinks.map((link) => (
                  <div className="rounded-xl border p-4" key={link.id}>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-semibold">{link.tenantName}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{link.tenantSlug}</p>
                      </div>
                      <span className="rounded-full border px-2.5 py-1 text-xs font-semibold">{link.status}</span>
                    </div>
                    <p className="mt-3 font-mono text-xs">{link.externalWorkspaceRef}</p>
                    <p className="mt-2 text-xs text-muted-foreground">Updated {link.updatedAt.toLocaleString()}</p>
                  </div>
                )) : (
                  <p className="text-sm text-muted-foreground">No Mkety tenant is linked to Media yet.</p>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      ) : null}

      {isDomainsRouting && domainResellerConnections ? (
        <DomainResellerControlPanel tenant={tenant} connections={domainResellerConnections} />
      ) : null}

      {isMailOperations && mailOperations ? (
        <div className="space-y-6">
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Enterprise and custom Mail offers</CardTitle>
              <CardDescription>Create a customer-specific offer with explicit limits and a payment-provider checkout. Access and limits are activated only after a verified matching payment.</CardDescription>
            </CardHeader>
            <CardContent>
              <MailEnterpriseOffersPanel tenantSlug={tenant} customers={mailOperations.customers} offers={mailOperations.offers} />
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Internal Mail workspace</CardTitle>
              <CardDescription>
                Provision the reserved /mkety-ops tenant with an internal custom profile and no commercial monthly quotas. Platform daily caps and domain safety checks remain active; this does not create a domain or mailbox or enable external clients.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form action={bootstrapFirstPartyMailWorkspace.bind(null, tenant)}>
                <button className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
                  Provision internal Mail workspace
                </button>
              </form>
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Platform Mail identity</CardTitle>
              <CardDescription>Provision the internal SMTP identity used by Mkety platform mail and identity services. Zoho remains the root MX provider; Cloudflare sending is authenticated separately.</CardDescription>
            </CardHeader>
            <CardContent><FirstPartySmtpCredentialForm tenant={tenant} /></CardContent>
          </Card>
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>Mail delivery diagnostics</CardTitle>
              <CardDescription>Send one real first-party test message and inspect persisted queue/provider outcomes and safe error details.</CardDescription>
            </CardHeader>
            <CardContent>
              <MailDeliveryDiagnosticsPanel
                tenant={tenant}
                activity={mailOperations.activity}
                recentMessages={mailOperations.recentMessages}
              />
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <CardTitle>First-party mail migration and cutover</CardTitle>
              <CardDescription>Move the single Zoho hello mailbox into Mkety Mail, then cut over the full @mkety.com domain after acceptance checks pass.</CardDescription>
            </CardHeader>
            <CardContent>
              <FirstPartyMailCutoverPanel
                tenant={tenant}
                feedback={mailCutoverFeedback}
                testRoutes={testRoutes}
                testRoutesRemoved={testRoutesRemoved}
              />
            </CardContent>
          </Card>
          <Card className="rounded-2xl border-primary/20">
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle>Mail commercial catalog</CardTitle>
                  <CardDescription>
                    Canonical prices stay versioned in Billing. Reconcile creates missing plan/version/entitlement records but never rewrites billing history.
                  </CardDescription>
                </div>
                <form action={reconcileMailCatalog.bind(null, tenant)}>
                  <button className="rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">
                    Reconcile catalog
                  </button>
                </form>
              </div>
            </CardHeader>
            <CardContent className="grid gap-4 lg:grid-cols-3">
              {mailOperations.catalog.map((plan) => (
                <form
                  action={createMailPlanVersion.bind(null, tenant)}
                  key={plan.key}
                  className="rounded-xl border bg-muted/20 p-4"
                >
                  <input type="hidden" name="planKey" value={plan.key} />
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{plan.name}</p>
                      <p className="mt-1 font-mono text-xs text-muted-foreground">{plan.key} · v{plan.version}</p>
                    </div>
                    <span className="rounded-full bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground">
                      Active
                    </span>
                  </div>
                  <label className="mt-4 block text-xs font-medium">
                    Plan name
                    <input
                      className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
                      defaultValue={plan.name}
                      maxLength={255}
                      name="name"
                      required
                    />
                  </label>
                  <label className="mt-3 block text-xs font-medium">
                    Description
                    <textarea
                      className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
                      defaultValue={plan.description ?? ''}
                      maxLength={2000}
                      name="description"
                      required
                      rows={3}
                    />
                  </label>
                  <label className="mt-3 block text-xs font-medium">
                    Monthly price (USD)
                    <input
                      className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm"
                      defaultValue={(Number(plan.amountMinor) / 100).toFixed(2)}
                      inputMode="decimal"
                      name="monthlyPriceUsd"
                      pattern="\\d{1,6}(?:\\.\\d{1,2})?"
                      required
                    />
                  </label>
                  <p className="mt-3 text-xs leading-5 text-muted-foreground">
                    Saving creates a new billing version. Existing subscriptions and historical settlements keep their original version and price.
                  </p>
                  <button className="mt-4 rounded-lg border px-3 py-2 text-sm font-semibold">
                    Create new price version
                  </button>
                </form>
              ))}
            </CardContent>
          </Card>

          <div className="space-y-4">
            {mailOperations.workspaces.length ? mailOperations.workspaces.map((workspace) => (
              <Card className="rounded-2xl" key={workspace.workspaceId}>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <CardTitle>{workspace.tenantName}</CardTitle>
                      <CardDescription>
                        {workspace.tenantSlug} · {workspace.paidPlanKey === 'mail-internal-custom' ? 'internal custom profile' : `paid plan ${workspace.paidPlanKey}`} · {workspace.domains.length} domain{workspace.domains.length === 1 ? '' : 's'}
                      </CardDescription>
                    </div>
                    <a className="text-sm font-semibold text-primary" href={'/t/' + workspace.tenantSlug + '/mail'}>
                      Open tenant Mail →
                    </a>
                  </div>
                </CardHeader>
                <CardContent className="space-y-5">
                  <form action={updateMailWorkspaceOperations.bind(null, tenant)} className="grid gap-3 rounded-xl border p-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
                    <input type="hidden" name="workspaceId" value={workspace.workspaceId} />
                    <input type="hidden" name="targetTenantId" value={workspace.tenantId} />
                    <label className="text-sm font-medium">
                      Workspace status
                      <select name="status" defaultValue={workspace.status} className="mt-2 w-full rounded-lg border bg-background px-3 py-2">
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                      </select>
                    </label>
                    <label className="text-sm font-medium">
                      Onboarding
                      <select name="onboardingStep" defaultValue={workspace.onboardingStep} className="mt-2 w-full rounded-lg border bg-background px-3 py-2">
                        <option value="domain">Domain setup</option>
                        <option value="ready">Ready</option>
                      </select>
                    </label>
                    <button className="rounded-lg border px-4 py-2 text-sm font-semibold">Save workspace</button>
                  </form>

                  <div className="space-y-3">
                    {workspace.domains.length ? workspace.domains.map((domain) => (
                      <form action={updateMailDomainOperations.bind(null, tenant)} key={domain.id} className="rounded-xl border bg-muted/15 p-4">
                        <input type="hidden" name="domainId" value={domain.id} />
                        <input type="hidden" name="targetTenantId" value={workspace.tenantId} />
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <p className="font-semibold">{domain.domain}</p>
                            <p className="text-xs text-muted-foreground">
                              Routing {domain.routingEnabled ? 'on' : 'off'} · Sending {domain.sendingEnabled ? 'on' : 'off'}
                            </p>
                          </div>
                          <button className="rounded-lg border px-3 py-2 text-sm font-semibold">Save domain</button>
                        </div>
                        <div className="mt-4 grid gap-3 md:grid-cols-5">
                          {[
                            ['status', 'Domain', domain.status],
                            ['spfStatus', 'SPF', domain.spfStatus],
                            ['dkimStatus', 'DKIM', domain.dkimStatus],
                            ['dmarcStatus', 'DMARC', domain.dmarcStatus],
                            ['mxStatus', 'MX', domain.mxStatus],
                          ].map(([name, label, value]) => (
                            <label className="text-xs font-medium" key={String(name)}>
                              {label}
                              <select name={String(name)} defaultValue={String(value)} className="mt-1 w-full rounded-lg border bg-background px-2 py-2 text-sm">
                                <option value="pending">Pending</option>
                                {name === "status" ? <option value="sending_ready">Outbound ready</option> : null}
                                <option value="verified">Verified</option>
                                <option value="failed">Failed</option>
                                <option value="disabled">Disabled</option>
                              </select>
                            </label>
                          ))}
                        </div>
                        <div className="mt-4 flex flex-wrap gap-5 text-sm">
                          <label className="flex items-center gap-2">
                            <input type="checkbox" name="routingEnabled" defaultChecked={domain.routingEnabled} />
                            Routing enabled
                          </label>
                          <label className="flex items-center gap-2">
                            <input type="checkbox" name="sendingEnabled" defaultChecked={domain.sendingEnabled} />
                            Sending enabled
                          </label>
                        </div>
                      </form>
                    )) : (
                      <p className="text-sm text-muted-foreground">No Mail domains connected yet.</p>
                    )}
                  </div>
                </CardContent>
              </Card>
            )) : (
              <Card className="rounded-2xl">
                <CardContent className="p-6 text-sm text-muted-foreground">No Mail workspaces have been provisioned yet.</CardContent>
              </Card>
            )}
          </div>
        </div>
      ) : null}

      {!isPayments && !isMailOperations && !isAiOperations && !isMediaConnector && !isDomainsRouting ? <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card className="rounded-2xl">
          <CardHeader>
            <CardTitle>Controlled module surface</CardTitle>
            <CardDescription>{controlModule.implementationNotes}</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-3 sm:grid-cols-2">
              {actions.map((action) => (
                <div key={action} className="rounded-xl border bg-muted/30 p-4 text-sm font-medium">
                  {action}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="rounded-2xl border-primary/20">
          <CardHeader>
            <CardTitle>Safety boundary</CardTitle>
            <CardDescription>
              Required permission: <span className="font-mono">{controlModule.requiredPermission}</span>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5 text-sm text-muted-foreground">
            <div>
              <p className="mb-2 font-medium text-foreground">Editable here</p>
              <ul className="list-disc space-y-1 pl-4">
                {controlModule.editableScope.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-2 font-medium text-foreground">Protected from admin editing</p>
              <ul className="list-disc space-y-1 pl-4">
                {controlModule.protectedScope.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <p>Domain routing must follow the approved Mkety map: mkety.com, app.mkety.com, api.mkety.com, origin.mkety.com, and *.mkety.app.</p>
          </CardContent>
        </Card>
      </div> : null}
    </div>
  );
}

export default async function PlatformControlModulePage(props: PlatformControlModulePageProps) {
  return withRequestDatabase(() => renderPlatformControlModulePage(props));
}
