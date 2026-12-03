'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';

import {
  type MailTestRouteActionState,
  prepareFirstPartyMailTestRoutes,
} from '@/features/mail/server/mail-cutover-actions';
import { Button } from '@/shared/components/ui';

const feedback: Record<string, string> = {
  'test-domain':
    'The isolated test domain could not be claimed in the first-party Mail workspace. Root DNS was not changed.',
  'test-domain-claimed': 'The isolated test domain is already assigned to another workspace, so setup stopped safely.',
  'test-dns-conflict':
    'The test subdomain has a conflicting DNS record. Resolve that subdomain conflict and retry; root mail DNS was not targeted.',
  'test-routing-provider':
    'Cloudflare could not enable Email Routing for the isolated test subdomain. Check the Mail Cloudflare token permissions and Email Routing status, then retry.',
  'test-dns-pending': 'Cloudflare has not published its expected MX records in the zone yet. Retry in a few minutes.',
  'test-dns-propagating':
    'Cloudflare created the test-subdomain MX records, but public DNS is not resolving them yet. No test addresses were activated; retry in a few minutes.',
  'test-no-mailboxes':
    'No active root mailboxes were found to receive these tests. Add or activate the intended mailbox first.',
  'test-address-conflict':
    'A test address conflicts with an existing mailbox or a different target. No conflicting address was activated.',
  'test-route-pending':
    'Cloudflare could not finish creating one or more recipient routes. Completed routes can be reused safely; retry setup.',
  'test-unexpected':
    'Setup stopped unexpectedly. No root MX changes are made by this action. Contact support with the reference shown below.',
};

function PrepareButton() {
  const { pending } = useFormStatus();
  return (
    <Button aria-busy={pending} disabled={pending} size="sm" type="submit" variant="outline">
      {pending ? 'Preparing test routes…' : 'Prepare test routes'}
    </Button>
  );
}

export function FirstPartyMailTestRoutesForm({
  tenant,
  initialFeedback,
  initialTestRoutes,
}: {
  tenant: string;
  initialFeedback?: string | null;
  initialTestRoutes?: string | null;
}) {
  const action = prepareFirstPartyMailTestRoutes.bind(null, tenant);
  const [state, formAction] = useActionState<MailTestRouteActionState, FormData>(action, { status: 'idle' });

  return (
    <div className="space-y-2">
      <form action={formAction}>
        <PrepareButton />
      </form>
      {state.status === 'success' ? (
        <p className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs" role="status">
          Prepared {state.count} inbound test route{state.count === 1 ? '' : 's'}. Send a new message to each listed
          address and verify it appears in the corresponding Mkety Mail inbox.
        </p>
      ) : null}
      {state.status === 'error' ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs" role="alert">
          {feedback[state.code] ?? 'Test route setup failed safely.'}
          {state.reference ? <span className="mt-1 block font-mono">Reference: {state.reference}</span> : null}
        </p>
      ) : null}
      {state.status === 'idle' && initialFeedback && feedback[initialFeedback] ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs" role="status">
          {feedback[initialFeedback]}
        </p>
      ) : null}
      {state.status === 'idle' && initialTestRoutes ? (
        <p className="rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs" role="status">
          Prepared {initialTestRoutes} inbound test route{initialTestRoutes === '1' ? '' : 's'}. Send a new message to
          each listed address and verify delivery.
        </p>
      ) : null}
    </div>
  );
}
