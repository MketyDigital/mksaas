import { desc, eq, inArray } from 'drizzle-orm';

import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { db } from '@/shared/db/cloudflare';
import { studioBriefs, users } from '@/shared/db/schema';

import { transitionStudioBrief } from '../server/studio-agreement-admin-actions';

export async function StudioBriefOpsPanel({ tenant }: { tenant: string }) {
  const rows = await db.select({ brief: studioBriefs, email: users.email }).from(studioBriefs)
    .innerJoin(users, eq(users.id, studioBriefs.userId)).where(inArray(studioBriefs.status, ['submitted', 'reviewed']))
    .orderBy(desc(studioBriefs.createdAt), desc(studioBriefs.id)).limit(50);
  return <section className="space-y-3 rounded border p-3 text-sm">
    <h3 className="font-semibold">Production brief intake</h3>
    <p>Review the request and contact the customer separately. Review is not approval, funding or production dispatch.</p>
    {rows.length ? rows.map(({ brief, email }) => <details key={brief.id} className="space-y-2 rounded border p-3">
      <summary className="cursor-pointer font-medium">{brief.title} · {brief.status}</summary>
      <p className="break-all text-xs">Reference {brief.id} · identity {brief.userId} · {email || 'No email on account'}</p>
      <p className="whitespace-pre-wrap break-words">{brief.summary}</p>
      <p className="whitespace-pre-wrap break-words">Deliverables: {brief.deliverables}</p>
      <p>Timeline: {brief.timeline || 'To be discussed'}</p>
      <form action={transitionStudioBrief.bind(null, tenant)}><input type="hidden" name="briefId" value={brief.id}/><input type="hidden" name="operation" value={brief.status === 'submitted' ? 'review' : 'close'}/>
        <ConfirmSubmitButton confirmMessage="Record this intake review status only? No agreement or entitlement is created.">{brief.status === 'submitted' ? 'Mark reviewed' : 'Close brief'}</ConfirmSubmitButton>
      </form>
    </details>) : <p>No open production briefs.</p>}
  </section>;
}
