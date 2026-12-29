import { and, desc, eq, like } from 'drizzle-orm';

import { db } from '@/shared/db/cloudflare';
import { privateArtifactRevisions, productContracts, productEngagements } from '@/shared/db/schema';
import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/components/ui/card';

import { draftStudioAgreement, reviewStudioJobLink, reviewStudioUploadRights, transitionStudioAgreement } from '../server/studio-agreement-admin-actions';
import { StudioBriefOpsPanel } from './StudioBriefOpsPanel';
import { studioUploadPrefix } from '../server/studio-upload-admission';

export async function StudioAgreementOpsPanel({ tenant }: { tenant: string }) {
  const rows = await db.select({ id: productContracts.id, version: productContracts.version, status: productContracts.status,
    tenantId: productEngagements.tenantId, engagementId: productEngagements.id, engagementKey: productEngagements.engagementKey })
    .from(productContracts).innerJoin(productEngagements, eq(productEngagements.id, productContracts.engagementId))
    .where(eq(productEngagements.productKey, 'studio')).orderBy(desc(productContracts.startsAt), desc(productContracts.id)).limit(25);
  return <Card>
    <CardHeader><CardTitle>Studio contract intake and provisioning</CardTitle><CardDescription>Draft an immutable agreement, offer for customer acceptance, then provision only after verified funding. Upload allowance is an optional customer-agreed volume, never an environment variable.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      {process.env.MKETY_STUDIO_BRIEFS_ENABLED === 'true' ? <StudioBriefOpsPanel tenant={tenant}/> : null}
      <form action={draftStudioAgreement.bind(null, tenant)} className="space-y-2 rounded border p-3">
        <label className="block text-sm">Customer tenant UUID <input required name="tenantId" className="w-full rounded border bg-background p-2" /></label>
        <label className="block text-sm">Engagement key <input required name="engagementKey" className="w-full rounded border bg-background p-2" /></label>
        <label className="block text-sm">Exact agreement terms JSON <textarea required name="terms" rows={8} maxLength={64000} className="w-full rounded border bg-background p-2 font-mono" /></label>
        <p className="text-xs">Complimentary trial: studioTrial with maxAttempts (1–3), maxDurationMs (1000–15000), modes; zero commitment/minimum/service fee, full_period, fixed_project, one named signatory and project, USD, up to 7 days and 500 cents noncash allowance. Approve internal provider cost separately before provisioning. Paid promotion: studioPromotionPercent (60, 70 or 80) expands service allowance from verified payment, not refundable cash.</p>
        <p className="text-xs">For uploads explicitly include media-upload, allowed studioProjectIds, and studioUploads with totalBytes (integer string), maxFiles and maxFileBytes (integers). Omission denies new uploads. No defaults or automatic amendments.</p>
        <ConfirmSubmitButton confirmMessage="Create a new Studio draft agreement? No offer, funding or access is activated.">Create draft</ConfirmSubmitButton>
      </form>
      {rows.map((row) => <div className="space-y-2 rounded border p-3" key={row.id}>
        <p className="font-semibold">{row.engagementKey} · v{row.version} · {row.status}</p>
        <p className="break-all text-xs">Tenant {row.tenantId} · engagement {row.engagementId} · contract {row.id}</p>
        {['draft', 'accepted', 'active'].includes(row.status) ? <form action={transitionStudioAgreement.bind(null, tenant)}>
          <input type="hidden" name="tenantId" value={row.tenantId}/><input type="hidden" name="engagementId" value={row.engagementId}/>
          <input type="hidden" name="contractId" value={row.id}/><input type="hidden" name="operation" value={row.status === 'draft' ? 'offer' : row.status === 'accepted' ? 'provision' : 'suspend'}/>
          <ConfirmSubmitButton confirmMessage="Apply this explicit Studio agreement transition? Existing commercial checks remain mandatory.">{row.status === 'draft' ? 'Offer agreement' : row.status === 'accepted' ? 'Provision after verified funding' : 'Suspend agreement'}</ConfirmSubmitButton>
        </form> : null}
        {row.status === 'active' ? <>
          <StudioUploadReview tenant={tenant} row={row}/>
          <details className="text-sm">
            <summary className="cursor-pointer">Link reviewed shared job to agreement</summary>
            <form action={reviewStudioJobLink.bind(null, tenant)} className="space-y-2 py-2">
              <input type="hidden" name="tenantId" value={row.tenantId}/><input type="hidden" name="engagementId" value={row.engagementId}/>
              <p className="text-xs">Review the real job, exact request digest, approved agreement capability and immutable source rights. This makes status visible only; it does not dispatch work or change billing.</p>
              <label className="block">Job review JSON (contractId, jobId, capability, requestSha256, evidenceRef)
                <textarea name="review" rows={4} required className="w-full rounded border bg-background p-2 font-mono"/>
              </label>
              <ConfirmSubmitButton confirmMessage="Confirm that this exact job belongs to the agreement and its sources are reviewed?">Link reviewed job</ConfirmSubmitButton>
            </form>
          </details>
        </> : null}
      </div>)}
    </CardContent>
  </Card>;
}

async function StudioUploadReview({ tenant, row }: { tenant: string; row: { id: string; tenantId: string; engagementId: string } }) {
  const media = await db.select({ artifactId: privateArtifactRevisions.artifactId, revisionId: privateArtifactRevisions.revisionId,
    projectId: privateArtifactRevisions.projectId, sha256: privateArtifactRevisions.sha256, readyAt: privateArtifactRevisions.readyAt })
    .from(privateArtifactRevisions).where(and(eq(privateArtifactRevisions.tenantId, row.tenantId), eq(privateArtifactRevisions.product, 'studio'),
      like(privateArtifactRevisions.idempotencyKey, studioUploadPrefix(row.id) + '%'))).orderBy(desc(privateArtifactRevisions.createdAt)).limit(20);
  return <details className="text-sm">
    <summary className="cursor-pointer">Recent upload reservations and rights review</summary>
    {media.map((item) => <p className="break-all border-b py-2 text-xs" key={item.artifactId}>{item.readyAt ? 'Verified' : 'Pending'} · {JSON.stringify(item)}</p>)}
    <form action={reviewStudioUploadRights.bind(null, tenant)} className="space-y-2 py-2">
      <input type="hidden" name="tenantId" value={row.tenantId}/><input type="hidden" name="engagementId" value={row.engagementId}/>
      <label className="block">Reviewed rights JSON (contractId, artifactId, projectId, revisionId, sha256, capabilities, rightsUntil, retainUntil, evidenceRef)
        <textarea name="review" rows={5} required className="w-full rounded border bg-background p-2 font-mono"/>
      </label>
      <ConfirmSubmitButton confirmMessage="Confirm the exact media revision, agreement, rights and retention evidence have been reviewed?">Approve reviewed media rights</ConfirmSubmitButton>
    </form>
  </details>;
}
