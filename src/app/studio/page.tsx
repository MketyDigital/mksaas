import { headers } from 'next/headers';
import { notFound } from 'next/navigation';

import { StudioPortalClient } from '@/features/product-contracts/components/StudioPortalClient';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Mkety Studio', robots: { index: false, follow: false } };

export default async function StudioPortalPage() {
  const requestHeaders = await headers();
  if (requestHeaders.get('host')?.toLowerCase() !== 'studio.mkety.com' ||
    process.env.MKETY_STUDIO_PORTAL_ENABLED !== 'true' || process.env.MKETY_STUDIO_AUTH_ENABLED !== 'true') notFound();
  return <StudioPortalClient />;
}
