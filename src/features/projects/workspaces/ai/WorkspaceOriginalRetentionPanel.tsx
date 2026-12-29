import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { db } from '@/shared/db/cloudflare';

import { reviewWorkspaceOriginalRetention } from '../../server/workspace-original-retention-operator';
import { createWorkspaceOriginalRetention } from '../../server/workspace-original-retention';

export async function WorkspaceOriginalRetentionPanel({tenant}:{tenant:string}){
  const rows=await createWorkspaceOriginalRetention(db).list();
  return <section className="space-y-3 rounded border p-3 text-sm">
    <h3 className="font-semibold">Hidden original-file retention review</h3>
    <p>Only hidden Workspace originals are eligible, after 15 minutes. Review retention law, customer intent and dependencies. A second operator may request conditional deletion after another 15 minutes. A third operator must verify physical purge and backup/soft-delete obligations before storage capacity is released. No automatic purge.</p>
    {rows.map(row=><details key={row.artifactId}><summary>{row.artifactId} · {row.byteLength} bytes · {row.storageDeleteAcceptedAt?'Provider accepted delete':row.retiredAt?'Retired':'Hidden'}</summary><pre className="whitespace-pre-wrap break-all">{JSON.stringify(row,null,2)}</pre></details>)}
    {!rows.length?<p>No pending hidden originals.</p>:null}
    <form action={reviewWorkspaceOriginalRetention.bind(null,tenant)} className="space-y-2">
      <label className="block">Exact review JSON<textarea name="review" required maxLength={6000} rows={5} className="w-full rounded border bg-background p-2 font-mono text-xs" placeholder={'{"tenantId":"<UUID>","projectId":"<UUID>","artifactId":"<UUID>","revisionId":"<UUID>","sha256":"<SHA256>","account":"<approved>","container":"<approved>","evidenceRef":"<review>","legalAndDependencyReviewComplete":true}'}/></label>
      <ConfirmSubmitButton name="operation" value="retire" confirmMessage="Retire this exact hidden original after legal and dependency review?">Record retirement</ConfirmSubmitButton>
      {process.env.MKETY_WORKSPACE_ORIGINAL_PURGE_ENABLED==='true'?<>
        <p>For deletion use only the five identity fields. For quota release add purgeEvidenceRef and physicalPurgeAndBackupReviewComplete: true, with separately verified evidence.</p>
        <ConfirmSubmitButton name="operation" value="delete" confirmMessage="Permanently request deletion of this exact reviewed Blob revision?">Request conditional deletion</ConfirmSubmitButton>
        <ConfirmSubmitButton name="operation" value="confirm" confirmMessage="Confirm independently verified physical purge and release only this storage claim?">Confirm physical purge</ConfirmSubmitButton>
      </>:null}
    </form>
  </section>;
}
