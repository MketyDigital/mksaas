import { eq } from 'drizzle-orm';
import { CheckCircle2, CircleDashed, Globe2, ShieldCheck } from 'lucide-react';

import { addMailDomain, retryMailDomainSetup } from '@/features/mail/server/domain-actions';
import { requireMailWorkspaceAccess } from '@/features/mail/server/workspace';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/shared/components/ui';
import { PageHeader } from '@/shared/components/ui/page-header';
import { db } from '@/shared/db/cloudflare';
import { mailDomains, mailWorkspaces } from '@/shared/db/schema';

export const dynamic='force-dynamic';

export default async function MailDomainsPage({params,searchParams}:{params:Promise<{tenant:string}>;searchParams:Promise<Record<string,string|undefined>>}){
  const {tenant}=await params;
  const query=await searchParams;
  const access=await requireMailWorkspaceAccess(tenant);
  const workspace=await db.query.mailWorkspaces.findFirst({where:eq(mailWorkspaces.tenantId,access.tenant.id)});
  if(!workspace) return null;
  const domains=await db.query.mailDomains.findMany({where:eq(mailDomains.workspaceId,workspace.id)});
  const action=addMailDomain.bind(null,tenant);

  return <div className="space-y-8">
    <PageHeader variant="hero" icon={<Globe2 className="h-5 w-5"/>} title="Business domains" description="Connect the domain you want to use for professional email. Mkety handles the technical checks for you."/>

    <Card className="rounded-2xl">
      <CardHeader><CardTitle>Connect a domain</CardTitle><CardDescription>Enter only your domain name. If it is already managed in Mkety DNS, setup is automatic. Otherwise we’ll guide the connection.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        {query.error==="domain"&&<div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">Enter a valid domain such as company.com.</div>}
        {query.error==="reserved-domain"&&<div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">This Mkety-owned domain is reserved for first-party Mail. Customer workspaces must connect a domain they control.</div>}
        {query.error==="claimed"&&<div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">This domain is already connected to another Mkety Mail workspace.</div>}
        {query.setup==="error"&&<div role="status" className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">Mkety could not reach the domain setup service. Check the Mail Cloudflare integration, then retry setup.</div>}
        {query.setup==="guided"&&<div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">No connected Cloudflare zone was found for this domain. Automatic routing and sender records are not active yet. An administrator needs to connect the domain’s DNS provider before setup can continue.</div>}
        {query.setup==="waiting"&&<div role="status" className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">The domain was found, but the required DNS checks are still pending. Retry after the DNS records have propagated.</div>}
        {query.setup==="ready"&&<div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-sm">Domain setup has been refreshed successfully.</div>}
        <form action={action} className="flex flex-col gap-3 sm:flex-row">
          <input className="min-w-0 flex-1 rounded-xl border bg-background px-4 py-3 outline-none focus:border-primary" name="domain" placeholder="company.com" required/>
          <button className="rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground">Connect domain</button>
        </form>
      </CardContent>
    </Card>

    <div className="space-y-4">
      {domains.map(domain=>{
        const outboundOnly=['mkety.com','mail.mkety.com'].includes(domain.domain)&&!domain.routingEnabled&&domain.sendingEnabled&&domain.spfStatus==='verified'&&domain.dkimStatus==='verified'&&domain.dmarcStatus==='verified';
        return <Card className="rounded-2xl" key={domain.id}>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div><CardTitle>{domain.domain}</CardTitle><CardDescription>{domain.routingEnabled?'Incoming mail routing is connected.':outboundOnly?'Outbound sending is ready; incoming mail remains with your existing provider.':'Connection is waiting for domain setup.'}</CardDescription></div>
            <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">{domain.routingEnabled?'Connected':outboundOnly?'Outbound ready':'Setup needed'}</span>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ['Incoming mail',outboundOnly?'external':domain.mxStatus],
              ['SPF',domain.spfStatus],
              ['DKIM',domain.dkimStatus],
              ['DMARC',domain.dmarcStatus],
            ].map(([label,status])=><div className="rounded-xl border p-3" key={label}>
              <div className="flex items-center gap-2">{status==='verified'||status==='external'?<CheckCircle2 className="h-4 w-4 text-emerald-600"/>:<CircleDashed className="h-4 w-4 text-muted-foreground"/>}<span className="font-medium">{label}</span></div>
              <p className="mt-1 text-xs text-muted-foreground">{status==='external'?'Managed by your existing mail provider':status==='verified'?'Ready':'Mkety is checking this'}</p>
            </div>)}
          </div>
          {outboundOnly&&<div className="mt-4 rounded-xl bg-muted/50 p-4 text-sm"><div className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary"/><p>Incoming mail stays with the existing provider. Mkety configures outbound sending only for this first-party domain.</p></div></div>}
          {!outboundOnly&&domain.status!=='ready'&&<form action={retryMailDomainSetup.bind(null,tenant,domain.id)} className="mt-4"><button className="rounded-xl border px-4 py-2 text-sm font-semibold hover:bg-muted">Retry domain setup</button></form>}
        </CardContent>
      </Card>;
      })}
      {!domains.length&&<Card className="rounded-2xl"><CardContent className="py-8 text-sm text-muted-foreground">No domain connected yet.</CardContent></Card>}
    </div>
  </div>;
}
