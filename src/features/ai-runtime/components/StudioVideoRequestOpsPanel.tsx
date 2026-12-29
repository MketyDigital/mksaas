import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { db } from '@/shared/db/cloudflare';
import { videoRequestSchema } from '@/shared/media/contracts';

import { reviewStudioVideoRequest } from '../server/studio-video-request-operator';
import { createStudioVideoRequests } from '../server/studio-video-requests';

export async function StudioVideoRequestOpsPanel({tenant}:{tenant:string}){
  const rows=await createStudioVideoRequests(db).pending();
  return <section className="space-y-3 rounded border p-3 text-sm">
    <h3 className="font-semibold">Pending video production reviews</h3>
    <p>Check actual source duration, prompt safety and rights against the selected exact approval. Queueing may use funded agreement allowance after a worker accepts the job. It does not provision GPU capacity.</p>
    {rows.map(row=>{
      const request=videoRequestSchema.parse(row.request);
      return <details key={row.id} className="space-y-2 rounded border p-2"><summary>{request.mode}-to-video · {row.id}</summary>
        <p className="break-all">Agreement {row.contractId} · project {row.projectId} · requester {row.requestedBy}</p>
        <pre className="whitespace-pre-wrap break-words">{JSON.stringify(request,null,2)}</pre>
        <form action={reviewStudioVideoRequest.bind(null,tenant)} className="space-y-2">
          <input type="hidden" name="id" value={row.id}/>
          <label className="block">Review evidence reference<input name="evidenceRef" required maxLength={160} className="w-full rounded border bg-background p-2"/></label>
          <label className="block">Approval record ID (required for queue)<input name="approvalId" className="w-full rounded border bg-background p-2"/></label>
          <ConfirmSubmitButton name="operation" value="reject" confirmMessage="Reject this exact production request?">Reject</ConfirmSubmitButton>
          {process.env.MKETY_STUDIO_VIDEO_QUEUE_ENABLED==='true'?<ConfirmSubmitButton name="operation" value="queue" confirmMessage="Queue this reviewed request under the selected agreement approval?">Queue reviewed request</ConfirmSubmitButton>:null}
        </form>
      </details>;
    })}
    {!rows.length?<p>No pending requests.</p>:null}
  </section>;
}
