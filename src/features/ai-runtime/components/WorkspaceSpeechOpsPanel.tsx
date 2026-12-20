import { desc } from 'drizzle-orm';

import { ConfirmSubmitButton } from '@/shared/components/ConfirmSubmitButton';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/components/ui/card';
import { db } from '@/shared/db/cloudflare';
import { workspaceSpeechRoutes } from '@/shared/db/schema';

import { createWorkspaceSpeechConnections } from '../server/studio-speech-connections';
import { approveWorkspaceSpeechRoute, disableWorkspaceSpeechConnection, saveWorkspaceSpeechConnection, toggleWorkspaceSpeechRoute } from '../server/workspace-speech-operator';

export async function WorkspaceSpeechOpsPanel({ tenant }: { tenant: string }) {
  const [connections, routes] = await Promise.all([createWorkspaceSpeechConnections(db).list(),
    db.select().from(workspaceSpeechRoutes).orderBy(desc(workspaceSpeechRoutes.approvedAt)).limit(50)]);
  return <Card>
    <CardHeader><CardTitle>Workspace Voice connections and rates</CardTitle><CardDescription>Independent Azure Speech approvals for Workspace; no Studio credential fallback, no global monetary cap. Routes start paused.</CardDescription></CardHeader>
    <CardContent className="space-y-3">
      {connections.map((connection) => <div key={connection.id} className="rounded border p-2 text-sm">
        <p>{connection.id} · {connection.status}</p><p>{String(connection.metadata.resource)} · {String(connection.metadata.region)}</p>
        {connection.status === 'active' ? <form action={disableWorkspaceSpeechConnection.bind(null, tenant, connection.id)}><ConfirmSubmitButton confirmMessage="Disable this Workspace-only Speech connection?">Disable</ConfirmSubmitButton></form> : null}
      </div>)}
      <form action={saveWorkspaceSpeechConnection.bind(null, tenant)} className="space-y-2 rounded border p-3">
        <label className="block text-sm">Connection UUID for rotation (optional)<input name="connectionId" className="w-full rounded border bg-background p-2"/></label>
        <label className="block text-sm">Azure Speech resource<input name="resource" required className="w-full rounded border bg-background p-2"/></label>
        <label className="block text-sm">Region<input name="region" required className="w-full rounded border bg-background p-2"/></label>
        <label className="block text-sm">API key<input name="apiKey" type="password" required autoComplete="new-password" className="w-full rounded border bg-background p-2"/></label>
        <ConfirmSubmitButton confirmMessage="Save this encrypted Workspace-only connection?">Save connection</ConfirmSubmitButton>
      </form>
      {routes.map((route) => <div key={route.id} className="rounded border p-2 text-sm">
        <p>{route.capability} · {route.rateVersion} · {route.enabled ? 'enabled' : 'paused'}</p>
        <pre className="overflow-auto text-xs">{JSON.stringify(route.policy, null, 2)}</pre>
        <form action={toggleWorkspaceSpeechRoute.bind(null, tenant, route.id, !route.enabled)}><ConfirmSubmitButton confirmMessage="Change this approved Workspace Voice route?">{route.enabled ? 'Pause route' : 'Enable route'}</ConfirmSubmitButton></form>
      </div>)}
      <form action={approveWorkspaceSpeechRoute.bind(null, tenant)} className="space-y-2 rounded border p-3">
        <label className="block text-sm">Immutable policy JSON<textarea required name="policy" maxLength={12000} rows={6} className="w-full rounded border bg-background p-2 font-mono"/></label>
        <p className="text-xs">Supply capability, connectionId, resource, region, modelVersion, rateVersion, exact positive credits and usdMicros per unit. Synthesis: voice and maxCharacters; dictation: maxSeconds. Pause previous route before enabling a replacement.</p>
        <ConfirmSubmitButton confirmMessage="Approve this rate version in paused state?">Approve paused route</ConfirmSubmitButton>
      </form>
    </CardContent>
  </Card>;
}
