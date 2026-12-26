import { db } from '@/shared/db/cloudflare';
import { studioMediaPolicies, videoIndexCache } from '@/shared/db/schema';

import { approveStudioMediaPolicy, disableStudioMediaPolicy, enableStudioMediaPolicy, reviewStudioCancellation, reviewStudioIndexEvidence } from '../server/studio-media-policy-operator';

/** Render only inside the permission-checked Platform Control page. */
export async function StudioMediaPolicyOpsPanel({ tenant }: { tenant: string }) {
  const rows = await db.select().from(studioMediaPolicies).limit(100);
  const indexes = (await db.select({ key: videoIndexCache.key, scope: videoIndexCache.scope, state: videoIndexCache.state })
    .from(videoIndexCache).limit(100)).filter(row => row.scope.product === 'studio' && row.state.state === 'pending');
  return <section className="space-y-3 rounded border p-4 text-sm">
    <h3 className="font-semibold">Studio media tariffs</h3>
    <p>Review agreement scope, meter definitions, provider allocation rates and evidence before enabling. New policies start paused.</p>
    {rows.map(row => <div key={row.id} className="space-y-2 rounded border p-2">
      <p>{row.kind} · {row.rateVersion} · {row.enabled ? 'Enabled' : 'Paused'}</p>
      <p className="break-all">Agreement {row.contractId} · project {row.projectId}</p>
      <pre className="whitespace-pre-wrap break-words">{JSON.stringify(row.policy, null, 2)}</pre>
      <form action={(row.enabled ? disableStudioMediaPolicy : enableStudioMediaPolicy).bind(null, tenant, row.id)}>
        <button type="submit">{row.enabled ? 'Pause policy' : 'Enable reviewed policy'}</button>
      </form>
    </div>)}
    <form action={approveStudioMediaPolicy.bind(null, tenant)} className="space-y-2">
      <label>Policy review JSON<textarea name="policy" required className="block w-full rounded border p-2" /></label>
      <button type="submit">Approve paused policy</button>
    </form>
    {indexes.map(row => <p key={row.key} className="break-all">Pending Indexer {row.key} · agreement {row.scope.contractId} · provider reference {row.state.providerId}</p>)}
    <form action={reviewStudioCancellation.bind(null, tenant)} className="space-y-2">
      <label>Verified cancellation and accounting review JSON<textarea name="policy" required className="block w-full rounded border p-2" /></label>
      <button type="submit">Reconcile stopped job</button>
    </form>
    <form action={reviewStudioIndexEvidence.bind(null, tenant)} className="space-y-2">
      <label>Verified Indexer usage evidence JSON<textarea name="policy" required className="block w-full rounded border p-2" /></label>
      <button type="submit">Record reviewed usage</button>
    </form>
  </section>;
}
