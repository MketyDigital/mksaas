import { env } from '@/shared/runtime/worker-bindings';
import { NextResponse } from 'next/server';

import { isDeploymentLookupAuthorized } from '@/features/deploy/server/hostname-lookup-auth';
import { findActiveMketyAppDeployment } from '@/features/deploy/server/hostname-repository';
import { withRequestDatabase } from '@/shared/db/request';

export async function POST(request: Request) {
  if (!isDeploymentLookupAuthorized(env.MKETY_DEPLOYMENT_LOOKUP_SECRET, request.headers.get('authorization'))) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const hostname = request.headers.get('x-mkety-customer-host') ?? '';
  return withRequestDatabase(async () => {
    const deployment = await findActiveMketyAppDeployment(hostname);
    if (!deployment) return NextResponse.json({ ok: false }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return NextResponse.json(
      {
        ok: true,
        deployment: {
          deploymentId: deployment.deploymentId,
          tenantId: deployment.tenantId,
          kind: deployment.kind,
          providerDeploymentRef: deployment.providerDeploymentRef,
        },
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  });
}
